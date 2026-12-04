import type { ServiceClient } from "@/lib/supabase/serviceClient";
import { sendSms } from "@/lib/sms/gateway";
import { readSmsApiKey } from "@/lib/sms/apiKey";

// Server side of the client cabinet (block 097). Web Crypto only, so the same
// code runs on Cloudflare Workers and in Node.
//
// What leaves the server and what stays:
//   link token  -- 32 random bytes in the URL /c/<token>; the database keeps
//                  only its SHA-256, so a copy of the database opens nothing.
//   code        -- 6 digits by SMS, stored as SHA-256(token hash + code),
//                  lives 10 minutes, 5 tries, single use.
//   session     -- 32 random bytes in an HttpOnly cookie, SHA-256 in the
//                  database, 12 hours, bound to this one link.

export const PORTAL_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const SESSION_HOURS = 12;

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

export function randomCode(): string {
  // Rejection sampling: no modulo bias toward low codes.
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < 4_294_000_000) return String(buf[0] % 1_000_000).padStart(6, "0");
  }
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const codeHash = (tokenHash: string, code: string) => sha256(`${tokenHash}:${code}`);

// "__Host-" makes the browser refuse the cookie unless it is Secure, for "/"
// and set by this exact host -- no subdomain can plant or read it. Plain
// http (local development) cannot carry such a cookie, hence the fallback.
export function sessionCookieName(secure: boolean): string {
  return secure ? "__Host-crm_portal" : "crm_portal";
}

export function isSecure(request: Request): boolean {
  const proto = request.headers.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0].trim() === "https";
  return new URL(request.url).protocol === "https:";
}

// +992 90 111 22 33 -> +992 ** *** 22 33: enough for the client to know
// where the code went, not enough to learn a stranger's number from a link.
export function maskPhone(phone: string): string {
  const d = phone.replace(/\D/g, "");
  if (d.length < 6) return "***";
  const tail = d.slice(-4);
  const head = d.length > 9 ? `+${d.slice(0, d.length - 9)} ` : "";
  return `${head}** *** ${tail.slice(0, 2)} ${tail.slice(2)}`;
}

export type PortalLang = "ru" | "tj";
export const portalLang = (v: unknown): PortalLang => (v === "tj" ? "tj" : "ru");

export function codeSmsText(code: string, lang: PortalLang): string {
  return lang === "tj"
    ? `Рамзи воридшавӣ ба кабинети шахсӣ: ${code}. Онро ба касе нагӯед.`
    : `Код входа в личный кабинет: ${code}. Никому его не сообщайте.`;
}

export function linkSmsText(company: string, url: string, lang: PortalLang): string {
  const who = company.trim() ? `${company.trim()}: ` : "";
  return lang === "tj"
    ? `${who}кабинети шахсии шумо — шартнома, ҷадвал ва пардохтҳо: ${url}`
    : `${who}ваш личный кабинет — договор, график и оплаты: ${url}`;
}

type CompanyProfile = { company_name?: string | null; sms_sender_name?: string | null };

// The company (or the subsidiary of block 095) the client deals with.
export async function portalCompany(supabase: ServiceClient, clientId: string): Promise<CompanyProfile> {
  const { data } = await supabase.rpc("portal_company", { p_client: clientId });
  return (data ?? {}) as CompanyProfile;
}

// One SMS to the client, under the sender name of their company.
export async function sendClientSms(
  supabase: ServiceClient,
  clientId: string,
  phone: string,
  text: string
): Promise<{ ok: boolean; detail?: string }> {
  const [apiKey, company, settings] = await Promise.all([
    readSmsApiKey(supabase),
    portalCompany(supabase, clientId),
    supabase.from("settings").select("sms_sender_name").maybeSingle(),
  ]);
  const sender = company.sms_sender_name || (settings.data?.sms_sender_name as string | null);
  if (!apiKey || !sender) return { ok: false, detail: "sms_not_configured" };
  return sendSms(apiKey, sender, phone, text);
}

export const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;
