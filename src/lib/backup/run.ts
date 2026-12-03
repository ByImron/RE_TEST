import type { ServiceClient } from "@/lib/supabase/serviceClient";
import {
  BackupError,
  backupFileName,
  backupPassword,
  backupTables,
  decryptBackup,
  encryptBackup,
  exportData,
  listUsers,
  type BackupData,
} from "@/lib/backup/archive";
import {
  downloadBackup,
  removeOldBackups,
  signedBackupUrl,
  uploadBackup,
  type BackupFolder,
} from "@/lib/backup/storage";
import { cleanupBackupMail, imapConfigured, MAX_ATTACHMENT_BYTES, sendBackupMail, smtpConfigured } from "@/lib/backup/mail";
import type { BackupOutcome } from "@/lib/telegram/report";

type BackupSettings = {
  backup_email: string | null;
  backup_keep_days: number;
  company_name: string | null;
};

async function loadSettings(supabase: ServiceClient): Promise<BackupSettings> {
  const { data } = await supabase
    .from("settings")
    .select("backup_email, backup_keep_days, company_name")
    .maybeSingle();
  return {
    backup_email: (data?.backup_email as string | null)?.trim() || null,
    backup_keep_days: Number(data?.backup_keep_days) || 7,
    company_name: (data?.company_name as string | null) ?? null,
  };
}

export type BackupRun = BackupOutcome & { path?: string };

/**
 * Полный цикл: выгрузить -> зашифровать -> в бакет -> письмом -> убрать
 * старые копии и письма. Ошибка письма или уборки бэкап не отменяет:
 * копия в хранилище уже есть, это и сообщается.
 */
export async function runBackup(
  supabase: ServiceClient,
  opts: { folder: BackupFolder; mail: boolean; cleanup: boolean }
): Promise<BackupRun> {
  const today = new Date().toISOString().slice(0, 10);
  let data: BackupData;
  let bytes: Uint8Array;
  let path: string;
  try {
    const password = backupPassword();
    data = await exportData(supabase);
    bytes = await encryptBackup(data, password);
    // Проверка, что архив читается тем же паролем, -- до того как считать
    // бэкап сделанным.
    await decryptBackup(bytes, password);
    path = `${opts.folder}/${backupFileName(data.meta.day)}`;
    await uploadBackup(supabase, path, bytes);
  } catch (err) {
    return { ok: false, day: today, error: err instanceof Error ? err.message : String(err) };
  }

  const settings = await loadSettings(supabase);
  const rows = Object.values(data.meta.counts).reduce((a, b) => a + b, 0);
  const result: BackupRun = {
    ok: true,
    day: data.meta.day,
    tables: Object.keys(data.tables).length,
    rows,
    bytes: bytes.byteLength,
    mail: "off",
    email: settings.backup_email,
    cleanup: { files: 0, mails: 0 },
    path,
  };

  if (opts.mail && settings.backup_email) {
    if (!smtpConfigured()) {
      result.mail = { error: "почта не настроена: SMTP_HOST / SMTP_USER / SMTP_PASS" };
    } else {
      try {
        const big = bytes.byteLength > MAX_ATTACHMENT_BYTES;
        await sendBackupMail({
          to: settings.backup_email,
          company: settings.company_name,
          day: data.meta.day,
          fileName: path.split("/").pop()!,
          bytes,
          downloadUrl: big ? await signedBackupUrl(supabase, path, 7 * 86_400) : undefined,
          summary: `Таблиц: ${result.tables}, строк: ${rows}.`,
        });
        result.mail = big ? "link" : "sent";
      } catch (err) {
        result.mail = { error: err instanceof Error ? err.message : String(err) };
      }
    }
  }

  if (opts.cleanup) {
    const errors: string[] = [];
    try {
      result.cleanup.files = await removeOldBackups(supabase, settings.backup_keep_days);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
    if (settings.backup_email && imapConfigured()) {
      try {
        result.cleanup.mails = await cleanupBackupMail(settings.backup_keep_days);
      } catch (err) {
        errors.push(`почта: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (errors.length) result.cleanup.error = errors.join("; ");
  }
  return result;
}

export function describeRun(r: BackupRun): string {
  if (!r.ok) return `Бэкап не сделан: ${r.error}`;
  const mail =
    r.mail === "sent"
      ? `письмо на ${r.email}`
      : r.mail === "link"
        ? `письмо со ссылкой на ${r.email}`
        : r.mail === "off"
          ? "без письма"
          : `письмо не ушло: ${r.mail.error}`;
  const kb = Math.max(1, Math.round(r.bytes / 1024));
  return (
    `Бэкап ${r.day}: ${r.tables} табл., ${r.rows} строк, ${kb} КБ; ${mail}` +
    (r.cleanup.files || r.cleanup.mails ? `; удалено старых: ${r.cleanup.files} файл., ${r.cleanup.mails} писем` : "") +
    (r.cleanup.error ? `; уборка: ${r.cleanup.error}` : "")
  );
}

// ---------------------------------------------------------------- restore

export type RestorePreview = {
  meta: { created_at: string; day: string; company: string | null };
  tables: Array<{ table: string; inFile: number; now: number }>;
  ignoredTables: string[];
  missing: {
    blocking: Array<{ table: string; email: string | null; id: string }>;
    nulled: number;
    skippedRows: number;
    names: string[];
  };
  // Сотрудники из файла, которых нет в этой базе (восстановление на новый
  // проект Supabase), но их e-mail известен:
  //   recreate -- учётная запись будет создана заново с тем же id и e-mail
  //               (пароль случайный, вход через «Забыли пароль»);
  //   matched  -- в этой базе уже есть человек с таким e-mail (обычно сам
  //               админ, который только что вошёл в новую установку): его
  //               строки в файле переписываются на его новый id.
  accounts: { recreate: string[]; matched: string[] };
};

type AccountPlan = {
  remap: Map<string, string>;
  create: Array<{ id: string; email: string }>;
};

type Analysis = {
  preview: RestorePreview;
  plan: AccountPlan;
  specs: Awaited<ReturnType<typeof backupTables>>;
};

async function planAccounts(supabase: ServiceClient, data: BackupData, missing: Set<string>): Promise<AccountPlan> {
  const plan: AccountPlan = { remap: new Map(), create: [] };
  if (!missing.size) return plan;
  const emailOf = new Map(data.meta.users.map((u) => [u.id, u.email?.trim() || null]));
  const byEmail = new Map<string, string>();
  for (const u of await listUsers(supabase)) {
    if (u.email) byEmail.set(u.email.trim().toLowerCase(), u.id);
  }
  for (const id of missing) {
    const email = emailOf.get(id);
    if (!email) continue; // без e-mail вернуть некого -- остаётся «отсутствующим»
    const existing = byEmail.get(email.toLowerCase());
    if (existing) plan.remap.set(id, existing);
    else plan.create.push({ id, email });
  }
  return plan;
}

// Строки файла, которые ссылаются на сотрудника, получившего в этой базе
// другой id (совпал по e-mail), переписываются на новый id. Только колонки с
// внешним ключом на auth.users -- их список даёт crm.backup_tables().
function remapUsers(data: BackupData, specs: Analysis["specs"], remap: Map<string, string>) {
  if (!remap.size) return;
  for (const spec of specs) {
    if (!spec.user_fks.length) continue;
    for (const row of data.tables[spec.table] ?? []) {
      for (const fk of spec.user_fks) {
        const v = row[fk.column];
        if (typeof v === "string" && remap.has(v)) row[fk.column] = remap.get(v)!;
      }
    }
  }
}

// Пароль, которого не знает никто: человек задаёт свой через «Забыли пароль».
function unknownPassword(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("") + "Aa1!";
}

async function analyse(supabase: ServiceClient, data: BackupData): Promise<Analysis> {
  const specs = await backupTables(supabase);
  const known = new Set(specs.map((s) => s.table));
  const { data: counts, error } = await supabase.rpc("backup_current_counts");
  if (error) throw new BackupError(error.message, "read_failed");
  const now = (counts ?? {}) as Record<string, number>;

  // Все сотрудники, на которых ссылается файл, -- одним запросом.
  const ids = new Set<string>();
  for (const spec of specs) {
    for (const fk of spec.user_fks) {
      for (const row of data.tables[spec.table] ?? []) {
        const v = row[fk.column];
        if (typeof v === "string" && v) ids.add(v);
      }
    }
  }
  const { data: missingIds, error: mErr } = await supabase.rpc("backup_missing_users", { p_ids: [...ids] });
  if (mErr) throw new BackupError(mErr.message, "read_failed");
  const absent = new Set((missingIds ?? []) as string[]);
  const plan = await planAccounts(supabase, data, absent);
  const recreated = new Set(plan.create.map((c) => c.id));
  // По-настоящему отсутствующие: ни вернуть, ни найти по e-mail нельзя.
  const missing = new Set([...absent].filter((id) => !plan.remap.has(id) && !recreated.has(id)));
  const emailOf = new Map(data.meta.users.map((u) => [u.id, u.email]));

  const blocking: RestorePreview["missing"]["blocking"] = [];
  let nulled = 0;
  let skippedRows = 0;
  for (const spec of specs) {
    const rows = data.tables[spec.table] ?? [];
    for (const fk of spec.user_fks) {
      for (const row of rows) {
        const v = row[fk.column];
        if (typeof v !== "string" || !missing.has(v)) continue;
        if (fk.action === "r" || fk.action === "a") {
          if (!blocking.some((b) => b.id === v && b.table === spec.table)) {
            blocking.push({ table: spec.table, id: v, email: emailOf.get(v) ?? null });
          }
        } else if (fk.action === "n") nulled++;
        else if (fk.action === "c") skippedRows++;
      }
    }
  }

  const preview: RestorePreview = {
    meta: { created_at: data.meta.created_at, day: data.meta.day, company: data.meta.company },
    tables: specs.map((s) => ({ table: s.table, inFile: data.tables[s.table]?.length ?? 0, now: now[s.table] ?? 0 })),
    ignoredTables: Object.keys(data.tables).filter((t) => !known.has(t)),
    missing: {
      blocking,
      nulled,
      skippedRows,
      names: [...missing].map((id) => emailOf.get(id) ?? id),
    },
    accounts: {
      recreate: plan.create.map((c) => c.email),
      matched: [...plan.remap.keys()].map((id) => emailOf.get(id) ?? id),
    },
  };
  return { preview, plan, specs };
}

export async function previewRestore(
  supabase: ServiceClient,
  path: string,
  password?: string | null
): Promise<RestorePreview> {
  const data = await decryptBackup(await downloadBackup(supabase, path), backupPassword(password));
  return (await analyse(supabase, data)).preview;
}

const STAGE_ROWS = 300;

/**
 * Восстановление: сначала бэкап текущего состояния (before-restore/), потом
 * файл раскладывается по crm.backup_stage и одна транзакция в базе
 * (crm.backup_restore_apply) заменяет данные. Ошибка -- база как была.
 */
export async function restoreBackup(
  supabase: ServiceClient,
  path: string,
  actorId: string,
  password?: string | null
): Promise<{ result: unknown; safetyPath: string | null; accounts: RestorePreview["accounts"] }> {
  const data = await decryptBackup(await downloadBackup(supabase, path), backupPassword(password));
  const { preview, plan, specs } = await analyse(supabase, data);
  if (preview.missing.blocking.length) {
    const who = [...new Set(preview.missing.blocking.map((b) => b.email ?? b.id))].join(", ");
    throw new BackupError(
      `В бэкапе есть деньги под отчёт у сотрудников без e-mail, которых нет в этой базе: ${who}. Сначала заведите их (Настройки -> Сотрудники), затем восстановите.`,
      "missing_users"
    );
  }

  const safety = await runBackup(supabase, { folder: "before-restore", mail: false, cleanup: false });
  if (!safety.ok) throw new BackupError(`Не удалось сохранить текущее состояние перед восстановлением: ${safety.error}`);

  const known = new Set(preview.tables.map((t) => t.table));
  const stage = crypto.randomUUID();
  // Учётные записи, созданные заново для этого восстановления. Если оно не
  // дошло до конца (база осталась как была), они удаляются: иначе остались бы
  // аккаунты без роли.
  const created: string[] = [];
  try {
    for (const acc of plan.create) {
      const { error } = await supabase.auth.admin.createUser({
        id: acc.id,
        email: acc.email,
        email_confirm: true,
        password: unknownPassword(),
      });
      if (error) throw new BackupError(`Не удалось вернуть учётную запись ${acc.email}: ${error.message}`, "other");
      created.push(acc.id);
    }
    remapUsers(data, specs, plan.remap);
    for (const [table, rows] of Object.entries(data.tables)) {
      if (!known.has(table)) continue;
      for (let i = 0, chunk = 0; i < rows.length; i += STAGE_ROWS, chunk++) {
        const { error } = await supabase
          .from("backup_stage")
          .insert({ stage_id: stage, table_name: table, chunk, rows: rows.slice(i, i + STAGE_ROWS) });
        if (error) throw new BackupError(`Загрузка ${table}: ${error.message}`, "other");
      }
    }
    const { data: result, error } = await supabase.rpc("backup_restore_apply", { p_stage: stage, p_actor: actorId });
    if (error) throw new BackupError(error.message, error.hint === "missing_users" ? "missing_users" : "other");
    return { result, safetyPath: safety.path ?? null, accounts: preview.accounts };
  } catch (err) {
    await supabase.from("backup_stage").delete().eq("stage_id", stage);
    for (const id of created) {
      await supabase.auth.admin.deleteUser(id).catch(() => undefined);
    }
    throw err;
  }
}
