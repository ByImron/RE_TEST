import type { ServiceClient } from "@/lib/supabase/serviceClient";

// Server settings the administrator enters on the site (Settings ->
// Подключения): mail, Telegram bot, backup password, scheduler. They live in
// crm.app_secrets (block 092), a table only the server's service key can read.
// Environment variables still work for installs that were set up with them;
// a value entered on the site wins, so changing it on the site always takes
// effect.
//
// Sync getters, filled per request: every route that needs these calls
// loadServerConfig() first. One deployment serves one company, so a value
// cached between two requests of the same deployment is the same value.

export const CONFIG_KEYS = [
  "smtp_host",
  "smtp_port",
  "smtp_user",
  "smtp_pass",
  "smtp_from",
  "imap_host",
  "imap_port",
  "imap_user",
  "imap_pass",
  "backup_password",
  "telegram_bot_token",
] as const;

export type ConfigKey = (typeof CONFIG_KEYS)[number];

/** Never sent to the browser: the screen only learns whether they are set. */
export const SECRET_KEYS: ReadonlySet<ConfigKey> = new Set([
  "smtp_pass",
  "imap_pass",
  "backup_password",
  "telegram_bot_token",
]);

const ENV_NAME: Record<ConfigKey, string> = {
  smtp_host: "SMTP_HOST",
  smtp_port: "SMTP_PORT",
  smtp_user: "SMTP_USER",
  smtp_pass: "SMTP_PASS",
  smtp_from: "SMTP_FROM",
  imap_host: "IMAP_HOST",
  imap_port: "IMAP_PORT",
  imap_user: "IMAP_USER",
  imap_pass: "IMAP_PASS",
  backup_password: "BACKUP_PASSWORD",
  telegram_bot_token: "TELEGRAM_BOT_TOKEN",
};

export function isConfigKey(k: string): k is ConfigKey {
  return (CONFIG_KEYS as readonly string[]).includes(k);
}

let fromDb: Partial<Record<ConfigKey, string>> = {};
let cronSecretFromDb = "";

/** Reads what the administrator saved on the site. Never throws: a database
 *  that is behind (no table yet) simply leaves the environment variables. */
export async function loadServerConfig(supabase: ServiceClient): Promise<void> {
  const { data, error } = await supabase.from("app_secrets").select("name, value");
  if (error) {
    fromDb = {};
    cronSecretFromDb = "";
    return;
  }
  const next: Partial<Record<ConfigKey, string>> = {};
  let cron = "";
  for (const row of (data ?? []) as Array<{ name: string; value: string | null }>) {
    const v = (row.value ?? "").trim();
    if (!v) continue;
    if (isConfigKey(row.name)) next[row.name] = v;
    else if (row.name === "cron_secret") cron = v;
  }
  fromDb = next;
  cronSecretFromDb = cron;
}

function envValue(key: ConfigKey): string {
  return (process.env[ENV_NAME[key]] ?? "").trim();
}

export function cfg(key: ConfigKey): string {
  return fromDb[key] || envValue(key);
}

export function cfgSource(key: ConfigKey): "site" | "env" | null {
  if (fromDb[key]) return "site";
  if (envValue(key)) return "env";
  return null;
}

/** Secrets the scheduler may present: the one made by «Включить фоновые
 *  задачи» (database) and the old CRON_SECRET environment variable. */
export function cronSecrets(): string[] {
  return [cronSecretFromDb, (process.env.CRON_SECRET ?? "").trim()].filter(Boolean);
}

/** Saves what the administrator typed. An empty value removes the setting
 *  (the environment variable, if any, applies again). */
export async function saveServerConfig(
  supabase: ServiceClient,
  values: Record<string, unknown>
): Promise<{ saved: ConfigKey[]; removed: ConfigKey[] }> {
  const upsert: Array<{ name: ConfigKey; value: string; updated_at: string }> = [];
  const remove: ConfigKey[] = [];
  const now = new Date().toISOString();
  for (const [k, raw] of Object.entries(values)) {
    if (!isConfigKey(k)) continue;
    const v = typeof raw === "string" ? raw.trim() : "";
    if (v) upsert.push({ name: k, value: v.slice(0, 2000), updated_at: now });
    else remove.push(k);
  }
  if (upsert.length) {
    const { error } = await supabase.from("app_secrets").upsert(upsert, { onConflict: "name" });
    if (error) throw new Error(error.message);
  }
  if (remove.length) {
    const { error } = await supabase.from("app_secrets").delete().in("name", remove);
    if (error) throw new Error(error.message);
  }
  await loadServerConfig(supabase);
  return { saved: upsert.map((u) => u.name), removed: remove };
}

export function smtpSettings() {
  const port = Number(cfg("smtp_port")) || 465;
  const user = cfg("smtp_user");
  return {
    host: cfg("smtp_host"),
    port,
    secure: port === 465,
    user,
    pass: cfg("smtp_pass"),
    from: cfg("smtp_from") || user,
  };
}

export function smtpConfigured(): boolean {
  const s = smtpSettings();
  return !!(s.host && s.user && s.pass);
}
