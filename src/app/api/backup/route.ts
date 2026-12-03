import { NextResponse } from "next/server";
import { adminErrorMessage, checkAdmin, getServiceClient, missingServiceEnv } from "@/lib/supabase/serviceClient";
import { BackupError } from "@/lib/backup/archive";
import { imapConfigured, smtpConfigured } from "@/lib/backup/mail";
import { cfg, cronSecrets, loadServerConfig } from "@/lib/serverConfig";
import { describeRun, previewRestore, restoreBackup, runBackup } from "@/lib/backup/run";
import { isBackupPath, listBackups, signedBackupUrl } from "@/lib/backup/storage";
import { RESTORE_WORDS } from "@/lib/backup/constants";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Настройки -> Данные -> Резервные копии (только админ):
//   status  -- что настроено, когда был последний бэкап, список файлов;
//   run     -- сделать бэкап сейчас (в хранилище + письмом);
//   link    -- временная ссылка на скачивание файла;
//   preview -- что в файле и что изменится (ничего не меняет);
//   restore -- восстановить, только с подтверждающим словом.
// Файл для восстановления браузер кладёт в бакет сам (uploads/), сюда
// приходит только путь -- большой файл не упирается в лимиты запроса.

type Body = { action?: string; path?: string; password?: string; confirm?: string };

const fail = (err: unknown, status = 400) =>
  NextResponse.json(
    {
      error: err instanceof Error ? err.message : String(err),
      code: err instanceof BackupError ? err.code : undefined,
    },
    { status }
  );

export async function POST(request: Request) {
  const supabase = getServiceClient();
  if (!supabase) return NextResponse.json({ error: missingServiceEnv() }, { status: 500 });
  const admin = await checkAdmin(supabase, request);
  if (!admin.ok) return NextResponse.json({ error: adminErrorMessage(admin) }, { status: 403 });
  const body = ((await request.json().catch(() => ({}))) ?? {}) as Body;
  await loadServerConfig(supabase);

  try {
    switch (body.action) {
      case "status": {
        const [{ data: jobs }, files] = await Promise.all([
          supabase.from("job_runs").select("job, last_day, started_at, finished_at, ok, result").in("job", ["backup", "tick"]),
          listBackups(supabase).catch(() => []),
        ]);
        const job = (name: string) => (jobs ?? []).find((j) => j.job === name) ?? null;
        return NextResponse.json({
          hasPassword: !!cfg("backup_password"),
          smtp: smtpConfigured(),
          imap: imapConfigured(),
          cronSecret: cronSecrets().length > 0,
          lastBackup: job("backup"),
          tick: job("tick"),
          files,
        });
      }
      case "run": {
        const run = await runBackup(supabase, { folder: "manual", mail: true, cleanup: true });
        if (!run.ok) return fail(run.error);
        return NextResponse.json({ ok: true, summary: describeRun(run), path: run.path });
      }
      case "link": {
        if (!body.path || !isBackupPath(body.path)) return fail("Неверный путь");
        return NextResponse.json({ url: await signedBackupUrl(supabase, body.path, 600) });
      }
      case "preview": {
        if (!body.path || !isBackupPath(body.path)) return fail("Неверный путь");
        return NextResponse.json(await previewRestore(supabase, body.path, body.password));
      }
      case "restore": {
        if (!body.path || !isBackupPath(body.path)) return fail("Неверный путь");
        if (!RESTORE_WORDS.includes((body.confirm ?? "").trim().toUpperCase())) {
          return fail("Не введено подтверждающее слово");
        }
        const r = await restoreBackup(supabase, body.path, admin.user.id, body.password);
        return NextResponse.json({ ok: true, ...r });
      }
      default:
        return fail("Неизвестное действие");
    }
  } catch (err) {
    return fail(err, err instanceof BackupError && err.code !== "other" ? 400 : 500);
  }
}
