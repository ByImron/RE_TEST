import type { ServiceClient } from "@/lib/supabase/serviceClient";
import { smsGatewayPhone } from "@/lib/phone";
import { sendSms } from "@/lib/sms/gateway";
import { readSmsApiKey } from "@/lib/sms/apiKey";
import { PAID_SMS_PRESETS, renderPaidSms } from "@/lib/sms/paidSmsText";
import { contractCompanies } from "@/lib/sms/contractCompanies";

// «Спасибо, получили» -- SMS клиенту через N минут после оплаты (блок 087).
//
// База сама ставит строку в crm.notification_queue, когда платёж отмечен
// оплаченным; здесь сервер (/api/cron/tick) забирает созревшие строки и
// отправляет. Текст собирается В МОМЕНТ ОТПРАВКИ из того, что в базе сейчас:
// если кассир за этот час поправил сумму или снял оплату, клиент получит
// исправленное или ничего.

export type PaidSmsRun = {
  sent: number;
  failed: number;
  skipped: number;
  retried: number;
  summary: string;
};

type QueueRow = {
  id: string;
  payment_id: string | null;
  contract_id: string | null;
  attempts: number;
};

type PaymentRow = {
  id: string;
  amount: number;
  paid: boolean;
  paid_date: string | null;
  due_date: string;
};

type ContractRow = {
  id: string;
  number: string | null;
  currency: string | null;
  status: string;
  amount: number;
  paid_amount: number;
  client: { name: string | null; phone: string | null; phone2: string | null } | null;
  object: { name: string | null } | null;
};

export async function processPaidSmsQueue(supabase: ServiceClient): Promise<PaidSmsRun> {
  const run: PaidSmsRun = { sent: 0, failed: 0, skipped: 0, retried: 0, summary: "" };

  const { data: claimed, error: claimError } = await supabase.rpc("notification_claim", {
    p_kind: "sms_paid",
    p_limit: 200,
  });
  if (claimError) {
    run.summary = `SMS после оплаты: ${claimError.message}`;
    return run;
  }
  const rows = (claimed ?? []) as QueueRow[];
  if (rows.length === 0) {
    run.summary = "SMS после оплаты: очередь пуста";
    return run;
  }

  const finish = async (
    ids: string[],
    status: "sent" | "skipped" | "failed" | "retry",
    extra: { phone?: string; message?: string; error?: string } = {}
  ) => {
    for (const id of ids) {
      await supabase.rpc("notification_finish", {
        p_id: id,
        p_status: status,
        p_phone: extra.phone ?? null,
        p_message: extra.message ?? null,
        p_error: extra.error ?? null,
        p_retry_minutes: 15,
      });
    }
    if (status === "sent") run.sent += ids.length;
    else if (status === "skipped") run.skipped += ids.length;
    else if (status === "failed") run.failed += ids.length;
    else run.retried += ids.length;
  };

  const { data: settings } = await supabase
    .from("settings")
    .select("sms_paid_enabled, sms_paid_template, sms_sender_name, company_name")
    .maybeSingle();

  const allIds = rows.map((r) => r.id);
  if (!settings?.sms_paid_enabled) {
    await finish(allIds, "skipped", { error: "SMS после оплаты выключено" });
    run.summary = `SMS после оплаты выключено: пропущено ${run.skipped}`;
    return run;
  }
  const apiKey = await readSmsApiKey(supabase);
  if (!apiKey || !settings.sms_sender_name) {
    await finish(allIds, "failed", { error: "Не заданы API-ключ или имя отправителя SMS" });
    run.summary = `SMS после оплаты: не заданы API-ключ или имя отправителя (${run.failed})`;
    return run;
  }
  const template = (settings.sms_paid_template as string | null)?.trim() || PAID_SMS_PRESETS.ru;

  const paymentIds = rows.map((r) => r.payment_id).filter((x): x is string => !!x);
  const contractIds = [...new Set(rows.map((r) => r.contract_id).filter((x): x is string => !!x))];

  const [paymentsRes, contractsRes] = await Promise.all([
    paymentIds.length
      ? supabase.from("contract_payments").select("id, amount, paid, paid_date, due_date").in("id", paymentIds)
      : Promise.resolve({ data: [], error: null }),
    contractIds.length
      ? supabase
          .from("contracts")
          .select("id, number, currency, status, amount, paid_amount, client:clients(name, phone, phone2), object:objects(name)")
          .in("id", contractIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (paymentsRes.error || contractsRes.error) {
    const msg = (paymentsRes.error ?? contractsRes.error)!.message;
    await finish(allIds, "retry", { error: msg });
    run.summary = `SMS после оплаты: ошибка чтения (${msg}), повтор через 15 мин`;
    return run;
  }
  const payments = new Map(((paymentsRes.data ?? []) as PaymentRow[]).map((p) => [p.id, p]));
  const contracts = new Map(((contractsRes.data ?? []) as unknown as ContractRow[]).map((c) => [c.id, c]));
  // A subsidiary's clients get the SMS under its own name and sender.
  const companies = await contractCompanies(supabase, contractIds);

  // Одно SMS на договор: несколько платежей подряд -- одна сумма.
  const groups = new Map<string, QueueRow[]>();
  for (const r of rows) {
    const key = r.contract_id ?? `row:${r.id}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }

  let firstError: string | undefined;
  for (const [contractId, group] of groups) {
    const contract = contracts.get(contractId);
    if (!contract || contract.status === "cancelled") {
      await finish(group.map((r) => r.id), "skipped", { error: "Договор удалён или отменён" });
      continue;
    }
    const live = group.filter((r) => r.payment_id && payments.get(r.payment_id)?.paid);
    const gone = group.filter((r) => !live.includes(r));
    if (gone.length) await finish(gone.map((r) => r.id), "skipped", { error: "Оплата снята до отправки" });
    if (live.length === 0) continue;

    const phone = smsGatewayPhone(contract.client?.phone) || smsGatewayPhone(contract.client?.phone2);
    if (!phone) {
      await finish(live.map((r) => r.id), "skipped", { error: "У клиента нет телефона" });
      continue;
    }

    const livePayments = live.map((r) => payments.get(r.payment_id!)!);
    const amountCents = livePayments.reduce((s, p) => s + Math.round(Number(p.amount) * 100), 0);
    const paidDate = livePayments
      .map((p) => p.paid_date ?? p.due_date)
      .sort()
      .at(-1) ?? null;
    const text = renderPaidSms(template, {
      clientName: contract.client?.name ?? "",
      amount: amountCents / 100,
      currency: contract.currency ?? "TJS",
      contractNumber: contract.number ?? "",
      paidDate,
      paidTotal: Number(contract.paid_amount ?? 0),
      remaining: Number(contract.amount ?? 0) - Number(contract.paid_amount ?? 0),
      object: contract.object?.name ?? "",
      company: companies.has(contractId)
        ? (companies.get(contractId)!.name ?? "")
        : ((settings.company_name as string | null) ?? ""),
    });

    const sender = companies.get(contractId)?.sender || (settings.sms_sender_name as string);
    const res = await sendSms(apiKey, sender, phone, text);
    if (res.ok) {
      await finish(live.map((r) => r.id), "sent", { phone, message: text });
    } else {
      if (!firstError) firstError = res.detail;
      await finish(live.map((r) => r.id), "retry", { phone, message: text, error: res.detail ?? "шлюз не принял" });
    }
  }

  run.summary =
    `SMS после оплаты: отправлено ${run.sent}` +
    (run.retried ? `, повтор позже ${run.retried}${firstError ? ` (${firstError})` : ""}` : "") +
    (run.failed ? `, ошибка ${run.failed}` : "") +
    (run.skipped ? `, пропущено ${run.skipped}` : "");
  return run;
}
