import { createClient } from "@supabase/supabase-js";

function makeServiceClient(url: string, key: string) {
  return createClient(url, key, { db: { schema: "crm" } });
}

export type ServiceClient = ReturnType<typeof makeServiceClient>;

export function getServiceClient(): ServiceClient | null {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) return null;
  return makeServiceClient(supabaseUrl, serviceRoleKey);
}

// Names the variable that's actually missing. The old blanket "Supabase not
// configured" was indistinguishable from the app having no Supabase at all,
// which sent people looking at the URL/anon key -- while the real gap was
// almost always SUPABASE_SERVICE_ROLE_KEY, the one var no route can work
// without and the one that was never documented.
export function missingServiceEnv(): string {
  const missing: string[] = [];
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) missing.push("NEXT_PUBLIC_SUPABASE_URL");
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) missing.push("SUPABASE_SERVICE_ROLE_KEY");
  // The UI recognises the variable name and shows step-by-step help
  // (components/settings/ServiceKeyNotice.tsx).
  return `Не задана переменная ${missing.join(" и ")} на сервере (Cloudflare: Workers & Pages → проект → Settings → Variables and Secrets; Vercel: Project Settings → Environment Variables). Без неё не работают Telegram, SMS-рассылка, бэкап и создание сотрудников.`;
}

// Two-factor sign-in (block 093): has this session entered the code, if it
// needs one? Asked of the database AS THE CALLER (crm.mfa_ok), so the server
// and the site follow one rule. A database without block 093 has no such
// function -- then nobody needs a code yet.
export async function sessionMfaOk(request: Request): Promise<boolean> {
  const caller = getUserScopedClient(request);
  if (!caller) return false;
  const { data, error } = await caller.rpc("mfa_ok");
  if (error) return error.code === "PGRST202" || error.code === "42883";
  return data === true;
}

// The signed-in user behind the request, or null. Unless allowWithoutCode is
// set, a session that still owes its two-factor code counts as not signed in
// (only the sign-in steps themselves may run before the code).
export async function requireUser(
  supabase: ServiceClient,
  request: Request,
  opts: { allowWithoutCode?: boolean } = {}
) {
  const authHeader = request.headers.get("authorization");
  const token = authHeader?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) return null;
  if (!opts.allowWithoutCode && !(await sessionMfaOk(request))) return null;
  return data.user;
}

// Same check, but says WHY it failed. "Not admin" and "the service key can't
// even talk to this Supabase project" are opposite problems -- the first is
// fixed in SQL, the second in Vercel env vars -- and collapsing them into
// one 403 sent the user chasing the wrong one.
export async function checkAdmin(
  supabase: ServiceClient,
  request: Request
): Promise<
  | { ok: true; user: { id: string; email?: string } }
  | { ok: false; reason: "no-token" | "bad-token" | "no-profile" | "not-admin" | "mfa"; detail?: string }
> {
  const authHeader = request.headers.get("authorization");
  const token = authHeader?.replace(/^Bearer\s+/i, "");
  if (!token) return { ok: false, reason: "no-token" };
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) {
    return { ok: false, reason: "bad-token", detail: error?.message };
  }
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", data.user.id)
    .maybeSingle();
  if (profileError) {
    return { ok: false, reason: "bad-token", detail: profileError.message };
  }
  if (!profile) return { ok: false, reason: "no-profile" };
  if (profile.role !== "admin") return { ok: false, reason: "not-admin" };
  if (!(await sessionMfaOk(request))) return { ok: false, reason: "mfa" };
  return { ok: true, user: data.user };
}

// A client that acts AS THE CALLER: anon key + the caller's JWT, so every
// query runs under RLS with the caller's own role and building scope. Server
// routes must use this -- not the service client -- whenever they read CRM
// data on behalf of a user; the service client sees everything and would
// happily hand a manager another building's contracts by id.
export function getUserScopedClient(request: Request) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!supabaseUrl || !anonKey || !token) return null;
  return createClient(supabaseUrl, anonKey, {
    db: { schema: "crm" },
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
}

// What SUPABASE_SERVICE_ROLE_KEY on the server actually looks like, so the
// "bad-token" message below can name the real problem instead of always
// guessing "wrong project".
//
// Supabase has TWO key systems, and pasting the wrong one produces the exact
// same GoTrue error ("Invalid API key") as a key from a different project
// entirely -- there is nothing in that error text to tell them apart:
//   - legacy: anon/service_role are JWTs, starting "eyJ".
//   - current: publishable/secret keys, starting "sb_publishable_"/"sb_secret_".
// A project already issuing sb_publishable_... anon keys (visible from the
// browser, so this app can check it) is on the current system, and its
// service key must be sb_secret_..., not a legacy JWT -- Supabase can
// disable legacy keys project-wide once a project has moved over, at which
// point an old JWT stops working even though it "looks right" and was
// copied from the correct project.
function serviceKeyFormatHint(): string | null {
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  const projectIsOnNewKeys = anonKey.startsWith("sb_publishable_");
  if (serviceKey.startsWith("sb_publishable_")) {
    // The single most specific mistake to catch: the two keys sit side by
    // side on the same Supabase page, and only one letter (a "publishable"
    // vs "secret") tells them apart.
    return "SUPABASE_SERVICE_ROLE_KEY на сервере начинается с sb_publishable_ -- это ПУБЛИЧНЫЙ (anon) ключ, вставленный не в то поле. Нужен ключ, начинающийся с sb_secret_, из той же страницы Project Settings → API Keys.";
  }
  if (serviceKey.startsWith("sb_secret_")) {
    return null; // Right shape -- if it still fails, it really is the wrong project or a stale value.
  }
  if (projectIsOnNewKeys && (serviceKey.startsWith("eyJ") || serviceKey.includes("."))) {
    return "Этот проект уже выдаёт ключи нового формата (sb_publishable_.../sb_secret_...), а SUPABASE_SERVICE_ROLE_KEY на сервере — старый JWT-ключ. Supabase мог отключить старые ключи после перехода на новые, и тогда даже правильный старый ключ перестаёт работать. Возьмите ключ, начинающийся с sb_secret_, из Project Settings → API Keys.";
  }
  return null;
}

// Turns a failed admin check into a sentence that names the actual next step.
// Shared, so every admin-gated route explains itself the same way instead of
// answering a bare "Unauthorized" -- which is indistinguishable between "your
// session expired", "the server key is from the wrong project" and "you simply
// aren't an admin", three problems fixed in three different places.
export function adminErrorMessage(check: Awaited<ReturnType<typeof checkAdmin>>): string {
  if (check.ok) return "";
  switch (check.reason) {
    case "no-token":
      return "Сессия не передана. Выйдите из программы и войдите заново.";
    case "bad-token": {
      const formatHint = serviceKeyFormatHint();
      const generic = `SUPABASE_SERVICE_ROLE_KEY на сервере взят из ДРУГОГО проекта Supabase — он должен быть из того же проекта, что и NEXT_PUBLIC_SUPABASE_URL. Скопируйте правильный ключ именно из этого проекта (Project Settings → API Keys) и разверните сайт заново (Cloudflare: Deploy, Vercel: Redeploy).`;
      return `Сервер не смог проверить вашу сессию (${check.detail ?? "нет деталей"}). ${formatHint ?? `Чаще всего это значит, что ${generic}`}`;
    }
    case "no-profile":
      return "У вашей учётной записи нет роли. Роль выдаёт администратор: Настройки → Доступ → Сотрудники.";
    case "not-admin":
      return "Это может только администратор. Роль меняет администратор: Настройки → Доступ → Сотрудники.";
    case "mfa":
      return "Подтвердите вход кодом из приложения-аутентификатора (двухфакторная защита): обновите страницу или войдите заново.";
  }
}

/**
 * Does SUPABASE_SERVICE_ROLE_KEY belong to the same Supabase project as
 * NEXT_PUBLIC_SUPABASE_URL?
 *
 * This is the single most common way these routes break, and until now it
 * could only be diagnosed by a human comparing two opaque strings. The legacy
 * service key is a JWT carrying a `ref` claim -- the project ref -- and the URL
 * carries the same ref as its first hostname label, so the mismatch can simply
 * be reported.
 *
 * The payload is read WITHOUT verifying the signature, which is fine: nothing
 * is trusted from it, it is only compared against a value we already have. The
 * key never leaves the server.
 *
 * Returns null when it cannot tell -- the newer `sb_secret_...` keys are not
 * JWTs and carry no ref, and a wrong guess here would send someone chasing a
 * problem they don't have.
 */
export function serviceKeyProjectRef(): { urlRef: string; keyRef: string } | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  const parts = key.split(".");
  if (parts.length !== 3) return null; // not a legacy JWT key -- can't tell
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")
    ) as { ref?: string };
    const keyRef = payload.ref;
    const urlRef = new URL(url).hostname.split(".")[0];
    if (!keyRef || !urlRef) return null;
    return { urlRef, keyRef };
  } catch {
    return null;
  }
}
