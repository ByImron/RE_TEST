import {
  configure,
  TextReader,
  TextWriter,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
} from "@zip.js/zip.js";
import type { ServiceClient } from "@/lib/supabase/serviceClient";
import { cfg } from "@/lib/serverConfig";

// Бэкап = ZIP с шифрованием AES-256 (стандарт WinZip AES: открывается
// 7-Zip, WinRAR, архиватором Windows 11 и т.п. по паролю):
//   meta.json           -- когда, чья база, сколько строк, сотрудники (id + почта)
//   tables/<имя>.json   -- все строки таблицы как есть
// Пароль -- Настройки -> Подключения (или BACKUP_PASSWORD на сервере): в письмо,
// базу и браузер он не попадает. Без него бэкап не делается совсем -- архив
// с паспортными данными клиентов без шифрования в почту не уйдёт.

configure({ useWebWorkers: false });

export const BACKUP_FORMAT = "crm-backup";
export const BACKUP_VERSION = 1;

export type TableSpec = {
  table: string;
  pk: string[];
  columns: string[];
  user_fks: Array<{ column: string; action: "a" | "r" | "c" | "n" | "d" }>;
};

export type BackupMeta = {
  format: typeof BACKUP_FORMAT;
  version: number;
  created_at: string;
  day: string;
  company: string | null;
  time_zone: string | null;
  counts: Record<string, number>;
  users: Array<{ id: string; email: string | null }>;
};

export type BackupData = {
  meta: BackupMeta;
  tables: Record<string, Record<string, unknown>[]>;
};

export type BackupErrorCode = "no_password" | "bad_password" | "bad_file" | "read_failed" | "missing_users" | "other";

export class BackupError extends Error {
  code: BackupErrorCode;
  constructor(message: string, code: BackupErrorCode = "other") {
    super(message);
    this.code = code;
  }
}

export function backupPassword(override?: string | null): string {
  const p = (override ?? "").trim() || cfg("backup_password");
  if (!p) {
    throw new BackupError(
      "Не задан пароль архива: Настройки -> Подключения -> Пароль бэкапа. Без шифрования бэкап с данными клиентов не делается.",
      "no_password"
    );
  }
  return p;
}

export async function backupTables(supabase: ServiceClient): Promise<TableSpec[]> {
  const { data, error } = await supabase.rpc("backup_tables");
  if (error) throw new BackupError(`Список таблиц: ${error.message}`, "read_failed");
  return (data ?? []) as TableSpec[];
}

const PAGE = 1000;

// Все строки таблицы страницами по 1000 в порядке ключа; число строк
// сверяется с count -- бэкап, в котором тихо не хватает строк, хуже, чем
// никакого.
async function readTable(supabase: ServiceClient, spec: TableSpec): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  let total: number | null = null;
  for (let from = 0; ; from += PAGE) {
    let q = supabase.from(spec.table).select("*", from === 0 ? { count: "exact" } : undefined);
    for (const col of spec.pk) q = q.order(col, { ascending: true });
    const { data, error, count } = await q.range(from, from + PAGE - 1);
    if (error) throw new BackupError(`Таблица ${spec.table}: ${error.message}`, "read_failed");
    if (from === 0) total = count ?? null;
    const page = (data ?? []) as Record<string, unknown>[];
    rows.push(...page);
    if (page.length < PAGE) break;
    if (spec.pk.length === 0) {
      throw new BackupError(`Таблица ${spec.table} без ключа и больше ${PAGE} строк`, "read_failed");
    }
  }
  if (total != null && total !== rows.length) {
    throw new BackupError(`Таблица ${spec.table}: прочитано ${rows.length} из ${total} строк`, "read_failed");
  }
  return rows;
}

export async function listUsers(supabase: ServiceClient): Promise<Array<{ id: string; email: string | null }>> {
  const out: Array<{ id: string; email: string | null }> = [];
  for (let page = 1; page < 100; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new BackupError(`Список сотрудников: ${error.message}`, "read_failed");
    out.push(...data.users.map((u) => ({ id: u.id, email: u.email ?? null })));
    if (data.users.length < 1000) break;
  }
  return out;
}

export async function exportData(supabase: ServiceClient): Promise<BackupData> {
  const specs = await backupTables(supabase);
  const [{ data: now }, { data: settings }] = await Promise.all([
    supabase.rpc("company_now"),
    supabase.from("settings").select("company_name, time_zone").maybeSingle(),
  ]);
  const tables: BackupData["tables"] = {};
  for (const spec of specs) tables[spec.table] = await readTable(supabase, spec);
  const meta: BackupMeta = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    created_at: new Date().toISOString(),
    day: (now as { today?: string } | null)?.today ?? new Date().toISOString().slice(0, 10),
    company: (settings?.company_name as string | null) ?? null,
    time_zone: (settings?.time_zone as string | null) ?? null,
    counts: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length])),
    users: await listUsers(supabase),
  };
  return { meta, tables };
}

export async function encryptBackup(data: BackupData, password: string): Promise<Uint8Array> {
  const zip = new ZipWriter(new Uint8ArrayWriter(), { password, encryptionStrength: 3, level: 6 });
  await zip.add("meta.json", new TextReader(JSON.stringify(data.meta, null, 1)));
  for (const [name, rows] of Object.entries(data.tables)) {
    await zip.add(`tables/${name}.json`, new TextReader(JSON.stringify(rows)));
  }
  return zip.close();
}

export async function decryptBackup(bytes: Uint8Array, password: string): Promise<BackupData> {
  let reader: ZipReader<unknown>;
  try {
    reader = new ZipReader(new Uint8ArrayReader(bytes), { password });
  } catch {
    throw new BackupError("Это не ZIP-архив бэкапа", "bad_file");
  }
  try {
    const entries = await reader.getEntries().catch(() => {
      throw new BackupError("Это не ZIP-архив бэкапа", "bad_file");
    });
    const read = async (name: string) => {
      const e = entries.find((x) => x.filename === name);
      if (!e || e.directory) return null;
      try {
        return await e.getData(new TextWriter());
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (/password/i.test(msg)) {
          throw new BackupError("Неверный пароль архива (пароль бэкапа этой установки не подходит к файлу)", "bad_password");
        }
        throw new BackupError(`Файл повреждён: ${msg}`, "bad_file");
      }
    };
    const metaText = await read("meta.json");
    if (!metaText) throw new BackupError("В архиве нет meta.json -- это не бэкап CRM", "bad_file");
    const meta = JSON.parse(metaText) as BackupMeta;
    if (meta.format !== BACKUP_FORMAT) throw new BackupError("Это не бэкап CRM", "bad_file");
    if (meta.version > BACKUP_VERSION) {
      throw new BackupError("Бэкап сделан более новой версией программы -- сначала обновите программу", "bad_file");
    }
    const tables: BackupData["tables"] = {};
    for (const e of entries) {
      const m = /^tables\/([a-z0-9_]+)\.json$/.exec(e.filename);
      if (!m) continue;
      const text = await read(e.filename);
      const rows = JSON.parse(text ?? "[]") as unknown;
      if (!Array.isArray(rows)) throw new BackupError(`Таблица ${m[1]} в архиве повреждена`, "bad_file");
      tables[m[1]] = rows as Record<string, unknown>[];
    }
    return { meta, tables };
  } finally {
    await reader.close().catch(() => undefined);
  }
}

export function backupFileName(day: string, at = new Date()): string {
  const hhmmss = at.toISOString().slice(11, 19).replace(/:/g, "-");
  return `crm-backup_${day}_${hhmmss}.zip`;
}
