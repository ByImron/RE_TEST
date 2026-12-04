import { NextResponse, type NextRequest } from "next/server";
import { getServiceClient } from "@/lib/supabase/serviceClient";
import { smsGatewayPhone } from "@/lib/phone";
import {
  NO_STORE,
  PORTAL_TOKEN_RE,
  SESSION_HOURS,
  codeHash,
  codeSmsText,
  isSecure,
  maskPhone,
  portalLang,
  randomCode,
  randomToken,
  sendClientSms,
  sessionCookieName,
  sha256,
} from "@/lib/portal/server";
import type { PortalReply } from "@/lib/portal/types";

export const dynamic = "force-dynamic";

// The client cabinet's only door (block 097). No staff session, no Supabase
// account: the caller proves who they are with the link token from the URL
// plus a code sent by SMS to the phone in their client card, and then holds
// a 12-hour cookie bound to that link. Every answer is computed by the
// database functions crm.portal_* with the service key -- the browser never
// talks to the database here.
//
//   data    -> the statement, or need_code
//   start   -> send a code by SMS
//   verify  -> check the code, set the session cookie
//   logout  -> end the session

const reply = (body: PortalReply, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

export async function POST(request: NextRequest) {
  // A cross-site page cannot drive this: a JSON body needs a CORS preflight
  // this route never answers, the cookie is SameSite=Strict, and a browser
  // that says the request came from another site is refused outright.
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ status: "invalid" }, 403);
  if (!(request.headers.get("content-type") ?? "").includes("application/json")) {
    return reply({ status: "invalid" }, 415);
  }

  const supabase = getServiceClient();
  if (!supabase) return reply({ status: "error" }, 503);

  const body = (await request.json().catch(() => ({}))) as {
    action?: string;
    token?: string;
    code?: string;
    lang?: string;
  };
  const token = typeof body.token === "string" ? body.token : "";
  if (!PORTAL_TOKEN_RE.test(token)) return reply({ status: "invalid" }, 404);
  const tokenHash = await sha256(token);
  const secure = isSecure(request);
  const cookieName = sessionCookieName(secure);
  const session = request.cookies.get(cookieName)?.value ?? "";

  switch (body.action) {
    case "data": {
      if (PORTAL_TOKEN_RE.test(session)) {
        const { data: clientId, error } = await supabase.rpc("portal_session_client", {
          p_session_hash: await sha256(session),
          p_token_hash: tokenHash,
        });
        if (error) return reply({ status: "error" }, 500);
        if (clientId) {
          const { data, error: stError } = await supabase.rpc("portal_statement", { p_client: clientId });
          if (stError || !data) return reply({ status: "error" }, 500);
          return reply({ status: "ok", statement: data });
        }
      }
      const { data: link } = await supabase
        .from("client_portal_links")
        .select("id")
        .eq("token_hash", tokenHash)
        .is("revoked_at", null)
        .maybeSingle();
      return link ? reply({ status: "need_code" }) : reply({ status: "invalid" }, 404);
    }

    case "start": {
      const code = randomCode();
      const { data: issued, error } = await supabase.rpc("portal_code_issue", {
        p_token_hash: tokenHash,
        p_code_hash: await codeHash(tokenHash, code),
      });
      if (error || !issued) return reply({ status: "error" }, 500);
      const r = issued as { status: string; wait?: number; client_id?: string };
      if (r.status === "invalid") return reply({ status: "invalid" }, 404);
      if (r.status === "rate") return reply({ status: "rate", wait: r.wait ?? 60 }, 429);
      if (r.status === "locked") return reply({ status: "locked", wait: r.wait ?? 3600 }, 429);

      const { data: client } = await supabase
        .from("clients")
        .select("phone, phone2")
        .eq("id", r.client_id!)
        .maybeSingle();
      const phone = smsGatewayPhone(client?.phone) || smsGatewayPhone(client?.phone2);
      if (!phone) return reply({ status: "no_phone" }, 409);
      const sent = await sendClientSms(supabase, r.client_id!, phone, codeSmsText(code, portalLang(body.lang)));
      if (!sent.ok) {
        console.error("portal code sms failed:", sent.detail);
        return reply({ status: "sms_failed" }, 502);
      }
      return reply({ status: "sent", phone: maskPhone(phone) });
    }

    case "verify": {
      const code = (body.code ?? "").replace(/\D/g, "");
      if (code.length !== 6) return reply({ status: "wrong", left: 0 }, 400);
      const fresh = randomToken();
      const { data: verified, error } = await supabase.rpc("portal_code_verify", {
        p_token_hash: tokenHash,
        p_code_hash: await codeHash(tokenHash, code),
        p_session_hash: await sha256(fresh),
      });
      if (error || !verified) return reply({ status: "error" }, 500);
      const r = verified as { status: string; left?: number; wait?: number };
      if (r.status === "invalid") return reply({ status: "invalid" }, 404);
      if (r.status === "expired") return reply({ status: "expired" }, 410);
      if (r.status === "locked") return reply({ status: "locked", wait: r.wait ?? 3600 }, 429);
      if (r.status === "wrong") return reply({ status: "wrong", left: r.left ?? 0 }, 401);
      const res = reply({ status: "verified" });
      res.cookies.set(cookieName, fresh, {
        httpOnly: true,
        secure,
        sameSite: "strict",
        path: "/",
        maxAge: SESSION_HOURS * 3600,
      });
      return res;
    }

    case "logout": {
      if (PORTAL_TOKEN_RE.test(session)) {
        await supabase.rpc("portal_session_end", { p_session_hash: await sha256(session) });
      }
      const res = reply({ status: "need_code" });
      res.cookies.set(cookieName, "", { httpOnly: true, secure, sameSite: "strict", path: "/", maxAge: 0 });
      return res;
    }

    default:
      return reply({ status: "invalid" }, 400);
  }
}
