import { NextResponse } from "next/server";
import nodemailer from "nodemailer";
import { adminErrorMessage, checkAdmin, getServiceClient, missingServiceEnv } from "@/lib/supabase/serviceClient";
import {
  CONFIG_KEYS,
  SECRET_KEYS,
  cfg,
  cfgSource,
  loadServerConfig,
  saveServerConfig,
  smtpConfigured,
  smtpSettings,
  type ConfigKey,
} from "@/lib/serverConfig";
import type { ServiceClient } from "@/lib/supabase/serviceClient";
import { ensureAutomation, siteOrigin } from "@/lib/jobs/automation";

export const dynamic = "force-dynamic";

// Настройки -> Подключения (только админ):
//   status    -- что задано (секреты -- только «задано/нет»), фоновые задачи;
//   save      -- сохранить почту / токен бота / пароль бэкапа (пусто = убрать);
//   scheduler -- «Включить фоновые задачи»: адрес этого сайта + секрет +
//                задание pg_cron (crm.scheduler_enable, блок 092);
//   test-mail -- проверить вход на почтовый сервер (письмо не отправляется).

type Body = { action?: string; values?: Record<string, unknown>; url?: string };

async function status(supabase: ServiceClient) {
  const values: Partial<Record<ConfigKey, string | null>> = {};
  const source: Partial<Record<ConfigKey, "site" | "env" | null>> = {};
  for (const key of CONFIG_KEYS) {
    source[key] = cfgSource(key);
    // Secrets never leave the server; plain settings (server name, login)
    // are shown so the form can be edited.
    values[key] = SECRET_KEYS.has(key) ? null : cfg(key) || null;
  }
  const [sched, tick] = await Promise.all([
    supabase.rpc("scheduler_status"),
    supabase.from("job_runs").select("finished_at, started_at, ok, result").eq("job", "tick").maybeSingle(),
  ]);
  const s = (sched.data ?? {}) as { job?: boolean | null; url?: string | null; has_secret?: boolean; vault?: boolean };
  return {
    values,
    source,
    smtpReady: smtpConfigured(),
    scheduler: {
      // null = the database is behind (no block 092 yet)
      available: !sched.error,
      job: s.job ?? null,
      url: s.url ?? null,
      hasSecret: !!s.has_secret,
      viaVault: !!s.vault,
      viaEnv: !!process.env.CRON_SECRET,
      lastTick: tick.data ?? null,
    },
  };
}

export async function POST(request: Request) {
  const supabase = getServiceClient();
  if (!supabase) return NextResponse.json({ error: missingServiceEnv() }, { status: 500 });
  const admin = await checkAdmin(supabase, request);
  if (!admin.ok) return NextResponse.json({ error: adminErrorMessage(admin) }, { status: 403 });
  const body = ((await request.json().catch(() => ({}))) ?? {}) as Body;
  await loadServerConfig(supabase);

  try {
    switch (body.action) {
      // Opening the page or saving switches on whatever can run by itself
      // now: background jobs, the bot's webhook (lib/jobs/automation).
      case "status": {
        const auto = await ensureAutomation(supabase, siteOrigin(request));
        return NextResponse.json({ ...(await status(supabase)), auto });
      }
      case "save": {
        await saveServerConfig(supabase, body.values ?? {});
        await loadServerConfig(supabase);
        const auto = await ensureAutomation(supabase, siteOrigin(request));
        return NextResponse.json({ ...(await status(supabase)), auto });
      }
      case "scheduler": {
        const url = (body.url ?? "").trim() || new URL(request.url).origin;
        const { data, error } = await supabase.rpc("scheduler_enable", { p_url: url });
        if (error) return NextResponse.json({ error: error.message }, { status: 400 });
        const result = (data ?? {}) as { error?: string | null };
        await loadServerConfig(supabase);
        return NextResponse.json({ ...(await status(supabase)), schedulerError: result.error ?? null });
      }
      case "test-mail": {
        if (!smtpConfigured()) return NextResponse.json({ ok: false, error: "Почта не заполнена" });
        const s = smtpSettings();
        const transporter = nodemailer.createTransport({
          host: s.host,
          port: s.port,
          secure: s.secure,
          auth: { user: s.user, pass: s.pass },
          connectionTimeout: 15_000,
        });
        try {
          await transporter.verify();
          return NextResponse.json({ ok: true });
        } catch (err) {
          return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }
      default:
        return NextResponse.json({ error: "Неизвестное действие" }, { status: 400 });
    }
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
