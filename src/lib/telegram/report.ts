import { escapeHtml } from "@/lib/telegram/api";

// Тексты отчётов в Telegram. Цифры считает база (crm.report_digest, блок 088);
// здесь только оформление -- по-русски или по-таджикски, как выбрал админ при
// подключении человека.

export type TgLang = "ru" | "tj";
export type ReportKind = "morning" | "evening";

type Sum = { currency: string; total: number | string; count?: number; contracts?: number };

export type Digest = {
  company: string | null;
  flow_day: string;
  agenda_day: string;
  received: Sum[];
  top_payments: Array<{ client: string | null; amount: number | string; currency: string; number: string | null; object: string | null }>;
  new_contracts: Sum[];
  units: Record<string, number>;
  finance_flow: Array<{ currency: string; income: number | string; expense: number | string }>;
  cash: Array<{ currency: string; value: number | string; on_hand?: number | string }>;
  overdue: Sum[];
  top_debtors: Array<{ client: string | null; total: number | string; currency: string; number: string | null; days: number }>;
  due: Sum[];
  tasks: { due: number; overdue: number };
};

const T = {
  ru: {
    morningTitle: "☀️ <b>Доброе утро! Сводка на {date}</b>",
    eveningTitle: "🌙 <b>Итоги дня — {date}</b>",
    receivedYesterday: "Поступило вчера",
    receivedToday: "Поступило сегодня",
    nothing: "нет",
    paymentsShort: "плат.",
    topPayments: "Крупные платежи",
    contractShort: "дог. №{n}",
    newContracts: "Новые договоры",
    contractsShort: "дог.",
    expenses: "Расходы",
    cash: "Касса сейчас",
    overdue: "Просрочка",
    topDebtors: "Главные должники",
    days: "{n} дн.",
    dueToday: "К оплате сегодня",
    dueTomorrow: "К оплате завтра",
    tasksToday: "Задачи на сегодня",
    tasksTomorrow: "Задачи на завтра",
    tasksOverdue: "просрочено",
    units: "Объекты",
    unit: { available: "свободно", reserved: "бронь", sold: "продано", rented: "аренда", in_progress: "в работе" } as Record<string, string>,
  },
  tj: {
    morningTitle: "☀️ <b>Субҳ ба хайр! Ҳисобот барои {date}</b>",
    eveningTitle: "🌙 <b>Натиҷаҳои рӯз — {date}</b>",
    receivedYesterday: "Дирӯз ворид шуд",
    receivedToday: "Имрӯз ворид шуд",
    nothing: "нест",
    paymentsShort: "пард.",
    topPayments: "Пардохтҳои калон",
    contractShort: "шарт. №{n}",
    newContracts: "Шартномаҳои нав",
    contractsShort: "шарт.",
    expenses: "Хароҷот",
    cash: "Хазина ҳозир",
    overdue: "Қарзи мӯҳлатгузашта",
    topDebtors: "Қарздорони асосӣ",
    days: "{n} рӯз",
    dueToday: "Имрӯз бояд пардохт шавад",
    dueTomorrow: "Пагоҳ бояд пардохт шавад",
    tasksToday: "Вазифаҳои имрӯз",
    tasksTomorrow: "Вазифаҳои пагоҳ",
    tasksOverdue: "мӯҳлаташ гузашта",
    units: "Объектҳо",
    unit: { available: "озод", reserved: "банд", sold: "фурӯхта", rented: "иҷора", in_progress: "дар кор" } as Record<string, string>,
  },
} as const;

export const BOT_TEXT = {
  ru: {
    linked: "✅ Готово! Сюда будут приходить: {list}.\nОтчёт сейчас — /report, отключить — /stop.",
    kinds: { morning: "утренний отчёт", evening: "итоги дня", backup: "статус бэкапа" },
    badCode: "Ссылка устарела или уже использована. Попросите администратора сделать новую: Настройки → Telegram.",
    noRole: "Отчёты получают только админ и директор.",
    stopped: "Отчёты отключены. Включить снова может администратор в Настройках → Telegram.",
    notLinked: "Этот чат не подключён к CRM. Попросите у администратора ссылку-приглашение.",
    help: "Команды: /report — отчёт сейчас, /stop — отключить отчёты.",
    test: "🔔 Проверка связи: бот CRM на месте.",
  },
  tj: {
    linked: "✅ Тайёр! Ба ин ҷо меояд: {list}.\nҲисобот ҳозир — /report, хомӯш кардан — /stop.",
    kinds: { morning: "ҳисоботи саҳар", evening: "натиҷаҳои рӯз", backup: "ҳолати нусхаи эҳтиётӣ" },
    badCode: "Пайванд кӯҳна шудааст ё аллакай истифода шудааст. Аз администратор хоҳиш кунед, ки пайванди нав созад: Танзимот → Telegram.",
    noRole: "Ҳисоботро танҳо админ ва директор мегиранд.",
    stopped: "Ҳисоботҳо хомӯш шуданд. Админ метавонад онҳоро дар Танзимот → Telegram боз фаъол кунад.",
    notLinked: "Ин чат ба CRM пайваст нест. Аз администратор пайванди даъват пурсед.",
    help: "Фармонҳо: /report — ҳисобот ҳозир, /stop — хомӯш кардани ҳисоботҳо.",
    test: "🔔 Санҷиши алоқа: боти CRM дар ҷояш аст.",
  },
} as const;

const BACKUP_TEXT = {
  ru: {
    ok: "✅ <b>Бэкап за {date} готов</b>: {tables} табл., {rows} строк, {size}.",
    mailOk: "Письмо отправлено на {email}.",
    mailLink: "Файл больше лимита почты — в письме ссылка на скачивание (7 дней).",
    mailFail: "⚠️ Письмо не отправлено: {err}",
    mailOff: "Адрес для писем не задан — копия только в хранилище.",
    cleanup: "Удалено старых: {files} файл., {mails} писем.",
    cleanupFail: "⚠️ Старые письма не удалены: {err}",
    fail: "❌ <b>Бэкап за {date} не сделан</b>: {err}",
  },
  tj: {
    ok: "✅ <b>Нусхаи эҳтиётӣ барои {date} тайёр</b>: {tables} ҷадвал, {rows} сатр, {size}.",
    mailOk: "Мактуб ба {email} фиристода шуд.",
    mailLink: "Файл аз ҳадди почта калон аст — дар мактуб пайванди боргирӣ (7 рӯз).",
    mailFail: "⚠️ Мактуб фиристода нашуд: {err}",
    mailOff: "Суроғаи почта муқаррар нашудааст — нусха танҳо дар анбор.",
    cleanup: "Нусхаҳои кӯҳна нест карда шуданд: {files} файл, {mails} мактуб.",
    cleanupFail: "⚠️ Мактубҳои кӯҳна нест карда нашуданд: {err}",
    fail: "❌ <b>Нусхаи эҳтиётӣ барои {date} сохта нашуд</b>: {err}",
  },
} as const;

const fill = (s: string, v: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));

export function money(n: number | string): string {
  const x = Number(n) || 0;
  const cents = Math.round(Math.abs(x) * 100);
  const int = Math.floor(cents / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const frac = cents % 100;
  return `${x < 0 ? "−" : ""}${int}${frac ? `,${frac.toString().padStart(2, "0")}` : ""}`;
}

export function dmy(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}.${m}.${y}`;
}

const sums = (rows: Sum[], unit?: string) =>
  rows.map((r) => `${money(r.total)} ${escapeHtml(r.currency)}${r.count != null && unit ? ` (${r.count} ${unit})` : ""}`).join(" · ");

/**
 * Утренний отчёт: движение за вчера, к оплате и задачи -- на сегодня.
 * Вечерний: движение за сегодня, к оплате и задачи -- на завтра.
 * Касса и расходы -- только тем, кому в программе открыты финансы.
 */
export function formatReport(d: Digest, kind: ReportKind, lang: TgLang, withFinance: boolean): string {
  const t = T[lang];
  const out: string[] = [];
  const title = kind === "morning" ? t.morningTitle : t.eveningTitle;
  out.push(fill(title, { date: dmy(kind === "morning" ? d.agenda_day : d.flow_day) }));
  if (d.company) out.push(`<i>${escapeHtml(d.company)}</i>`);
  out.push("");

  out.push(`💰 <b>${kind === "morning" ? t.receivedYesterday : t.receivedToday}:</b> ${d.received.length ? sums(d.received, t.paymentsShort) : t.nothing}`);
  if (d.top_payments.length) {
    out.push(`${t.topPayments}:`);
    for (const p of d.top_payments) {
      const where = [p.number ? fill(t.contractShort, { n: escapeHtml(p.number) }) : "", escapeHtml(p.object)].filter(Boolean).join(", ");
      out.push(`• ${escapeHtml(p.client) || "—"} — ${money(p.amount)} ${escapeHtml(p.currency)}${where ? ` (${where})` : ""}`);
    }
  }
  out.push(`📝 <b>${t.newContracts}:</b> ${d.new_contracts.length ? sums(d.new_contracts, t.contractsShort) : t.nothing}`);

  if (withFinance) {
    const exp = d.finance_flow.filter((f) => Number(f.expense) > 0);
    out.push(`📤 <b>${t.expenses}:</b> ${exp.length ? exp.map((f) => `${money(f.expense)} ${escapeHtml(f.currency)}`).join(" · ") : t.nothing}`);
    const cash = d.cash.filter((c) => Number(c.value) !== 0);
    out.push(`🏦 <b>${t.cash}:</b> ${cash.length ? cash.map((c) => `${money(c.value)} ${escapeHtml(c.currency)}`).join(" · ") : "0"}`);
  }

  out.push("");
  out.push(
    `⏰ <b>${t.overdue}:</b> ${
      d.overdue.length
        ? d.overdue.map((o) => `${money(o.total)} ${escapeHtml(o.currency)} (${o.contracts} ${t.contractsShort})`).join(" · ")
        : t.nothing
    }`
  );
  if (d.top_debtors.length) {
    out.push(`${t.topDebtors}:`);
    d.top_debtors.forEach((x, i) => {
      const num = x.number ? `, ${fill(t.contractShort, { n: escapeHtml(x.number) })}` : "";
      out.push(`${i + 1}. ${escapeHtml(x.client) || "—"} — ${money(x.total)} ${escapeHtml(x.currency)}, ${fill(t.days, { n: x.days })}${num}`);
    });
  }
  out.push(`📅 <b>${kind === "morning" ? t.dueToday : t.dueTomorrow}:</b> ${d.due.length ? sums(d.due, t.paymentsShort) : t.nothing}`);
  out.push(
    `✅ <b>${kind === "morning" ? t.tasksToday : t.tasksTomorrow}:</b> ${d.tasks.due}` +
      (d.tasks.overdue ? ` · ${t.tasksOverdue}: ${d.tasks.overdue}` : "")
  );

  const units = Object.entries(d.units ?? {}).filter(([, n]) => n > 0);
  if (units.length) {
    const order = ["available", "reserved", "sold", "rented", "in_progress"];
    units.sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
    out.push(`🏢 <b>${t.units}:</b> ${units.map(([k, n]) => `${t.unit[k] ?? escapeHtml(k)} ${n}`).join(" · ")}`);
  }
  return out.join("\n");
}

export type BackupOutcome =
  | {
      ok: true;
      day: string;
      tables: number;
      rows: number;
      bytes: number;
      mail: "sent" | "link" | "off" | { error: string };
      email?: string | null;
      cleanup: { files: number; mails: number; error?: string };
    }
  | { ok: false; day: string; error: string };

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function formatBackupStatus(o: BackupOutcome, lang: TgLang): string {
  const t = BACKUP_TEXT[lang];
  if (!o.ok) return fill(t.fail, { date: dmy(o.day), err: escapeHtml(o.error) });
  const lines = [fill(t.ok, { date: dmy(o.day), tables: o.tables, rows: money(o.rows), size: formatBytes(o.bytes) })];
  if (o.mail === "sent") lines.push(fill(t.mailOk, { email: escapeHtml(o.email ?? "") }));
  else if (o.mail === "link") lines.push(fill(t.mailOk, { email: escapeHtml(o.email ?? "") }), t.mailLink);
  else if (o.mail === "off") lines.push(t.mailOff);
  else lines.push(fill(t.mailFail, { err: escapeHtml(o.mail.error) }));
  if (o.cleanup.files || o.cleanup.mails) lines.push(fill(t.cleanup, { files: o.cleanup.files, mails: o.cleanup.mails }));
  if (o.cleanup.error) lines.push(fill(t.cleanupFail, { err: escapeHtml(o.cleanup.error) }));
  return lines.join("\n");
}

export function linkedText(lang: TgLang, r: { morning: boolean; evening: boolean; backup: boolean }): string {
  const t = BOT_TEXT[lang];
  const list = (["morning", "evening", "backup"] as const).filter((k) => r[k]).map((k) => t.kinds[k]);
  return fill(t.linked, { list: list.join(", ") || "—" });
}
