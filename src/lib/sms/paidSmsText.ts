import { renderContractTemplate } from "@/lib/contracts/renderTemplate";

// Текст SMS «спасибо, получили»: подстановки, образцы, счётчик частей.
// Отдельно от очереди -- этот файл берёт и экран настроек (предпросмотр).

export const PAID_SMS_PLACEHOLDERS = [
  "client_name",
  "amount",
  "currency",
  "contract_number",
  "paid_date",
  "paid_total",
  "remaining",
  "object",
  "company",
];

export const PAID_SMS_PRESETS = {
  ru: "{{client_name}}, спасибо! Получили ваш платёж {{amount}} {{currency}} по договору №{{contract_number}}. Остаток: {{remaining}} {{currency}}. {{company}}",
  tj: "{{client_name}}, ташаккур! Пардохти шумо {{amount}} {{currency}} аз рӯи шартномаи №{{contract_number}} қабул шуд. Бақия: {{remaining}} {{currency}}. {{company}}",
} as const;

// 12500.5 -> "12 500,50"; 12500 -> "12 500". Обычный пробел, не узкий
// неразрывный из Intl: в SMS он лишний символ вне алфавита.
export function smsMoney(n: number): string {
  const cents = Math.round(Math.abs(n) * 100);
  const int = Math.floor(cents / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const frac = cents % 100;
  return `${n < 0 ? "-" : ""}${int}${frac ? `,${frac.toString().padStart(2, "0")}` : ""}`;
}

function ddmmyyyy(iso: string | null | undefined): string {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return y && m && d ? `${d}.${m}.${y}` : iso;
}

// Сколько SMS-частей займёт текст: кириллица -> UCS-2 (70 / 67 на часть),
// латиница и цифры -> GSM-7 (160 / 153). Для подсказки на экране настроек.
export function smsSegments(text: string): { chars: number; parts: number; unicode: boolean } {
  const unicode = /[^\x00-\x7F]/.test(text);
  const chars = [...text].length;
  const single = unicode ? 70 : 160;
  const multi = unicode ? 67 : 153;
  const parts = chars === 0 ? 0 : chars <= single ? 1 : Math.ceil(chars / multi);
  return { chars, parts, unicode };
}

export function renderPaidSms(
  template: string,
  data: {
    clientName: string;
    amount: number;
    currency: string;
    contractNumber: string;
    paidDate: string | null;
    paidTotal: number;
    remaining: number;
    object: string;
    company: string;
  }
): string {
  return renderContractTemplate(template, {
    client_name: data.clientName,
    amount: smsMoney(data.amount),
    currency: data.currency,
    contract_number: data.contractNumber,
    paid_date: ddmmyyyy(data.paidDate),
    paid_total: smsMoney(data.paidTotal),
    remaining: smsMoney(Math.max(data.remaining, 0)),
    object: data.object,
    company: data.company,
  })
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

