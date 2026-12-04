import { NextResponse } from "next/server";
import {
  getServiceClient,
  getUserScopedClient,
  missingServiceEnv,
  requireUser,
} from "@/lib/supabase/serviceClient";
import { siteOrigin } from "@/lib/jobs/automation";
import { smsGatewayPhone } from "@/lib/phone";
import {
  NO_STORE,
  PORTAL_TOKEN_RE,
  linkSmsText,
  maskPhone,
  portalCompany,
  portalLang,
  randomToken,
  sendClientSms,
  sha256,
} from "@/lib/portal/server";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: NO_STORE });

// «Кабинет клиента» on the client card (block 097): see whether the client
// has a working link, make a new one (the old one stops working), take it
// away, or send it by SMS.
//
// The portal tables are closed to every browser, staff included, so this
// route is the only way in. It checks the caller AS THE CALLER: the client
// must be visible to them under their own row-level rules (their branch),
// and making or taking a link needs the right to work with sales.
export async function POST(request: Request) {
  const supabase = getServiceClient();
  if (!supabase) return fail(missingServiceEnv(), 503);
  const user = await requireUser(supabase, request);
  const caller = getUserScopedClient(request);
  if (!user || !caller) return fail("Сессия истекла. Войдите заново.", 401);

  const body = (await request.json().catch(() => ({}))) as {
    action?: string;
    clientId?: string;
    token?: string;
    lang?: string;
  };
  const clientId = body.clientId ?? "";
  if (!UUID_RE.test(clientId)) return fail("Не указан клиент.", 400);

  const { data: client } = await caller
    .from("clients")
    .select("id, name, phone, phone2")
    .eq("id", clientId)
    .maybeSingle();
  if (!client) return fail("Клиент не найден или нет доступа.", 404);
  const phone = smsGatewayPhone(client.phone) || smsGatewayPhone(client.phone2);

  if (body.action === "status") {
    const { data, error } = await supabase.rpc("portal_link_status", { p_client: clientId });
    if (error) return fail(error.message, 500);
    return NextResponse.json({ ...(data as object), phone: phone ? maskPhone(phone) : null }, { headers: NO_STORE });
  }

  const { data: canWrite } = await caller.rpc("can_write");
  if (canWrite !== true) return fail("Нужен доступ к продажам с правом изменения.", 403);

  const audit = (action: string, details: Record<string, unknown> = {}) =>
    supabase.from("audit_log").insert({
      actor_id: user.id,
      action,
      entity_type: "client",
      entity_id: clientId,
      details: { client: client.name, ...details },
    });

  switch (body.action) {
    case "create": {
      const token = randomToken();
      const { error } = await supabase.rpc("portal_link_create", {
        p_client: clientId,
        p_token_hash: await sha256(token),
        p_actor: user.id,
      });
      if (error) return fail(error.message, 500);
      await audit("portal_link");
      return NextResponse.json(
        { url: `${siteOrigin(request)}/c/${token}`, phone: phone ? maskPhone(phone) : null },
        { headers: NO_STORE }
      );
    }

    case "revoke": {
      const { error } = await supabase.rpc("portal_link_revoke", { p_client: clientId });
      if (error) return fail(error.message, 500);
      await audit("portal_revoke");
      return NextResponse.json({ ok: true }, { headers: NO_STORE });
    }

    case "sms": {
      // Only the client's own live link can be sent -- this is not a way to
      // send any text to anyone.
      const token = body.token ?? "";
      if (!PORTAL_TOKEN_RE.test(token)) return fail("Ссылка устарела. Создайте новую.", 400);
      const { data: link } = await supabase
        .from("client_portal_links")
        .select("id")
        .eq("client_id", clientId)
        .eq("token_hash", await sha256(token))
        .is("revoked_at", null)
        .maybeSingle();
      if (!link) return fail("Ссылка устарела. Создайте новую.", 409);
      if (!phone) return fail("У клиента не указан телефон.", 409);
      const company = await portalCompany(supabase, clientId);
      const url = `${siteOrigin(request)}/c/${token}`;
      const sent = await sendClientSms(
        supabase,
        clientId,
        phone,
        linkSmsText(company.company_name ?? "", url, portalLang(body.lang))
      );
      if (!sent.ok) {
        return fail(
          sent.detail === "sms_not_configured"
            ? "SMS не настроены: укажите API-ключ и имя отправителя в Настройках → SMS и Telegram."
            : `SMS не отправлено: ${sent.detail ?? "шлюз не принял"}`,
          502
        );
      }
      await audit("portal_sms", { phone: maskPhone(phone) });
      return NextResponse.json({ ok: true, phone: maskPhone(phone) }, { headers: NO_STORE });
    }

    default:
      return fail("Неизвестное действие.", 400);
  }
}
