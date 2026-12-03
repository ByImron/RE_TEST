import nodemailer from "nodemailer";
import { ImapFlow } from "imapflow";
import { cfg, smtpConfigured, smtpSettings } from "@/lib/serverConfig";

export { smtpConfigured };

// Письмо с бэкапом и уборка старых писем.
//
// Отправка -- тот же SMTP, что у писем клиентам (Настройки -> Подключения ->
// Почта; или переменные SMTP_*). Уборка -- по IMAP в ящике, КУДА приходят
// бэкапы: по умолчанию те же логин и пароль, что у SMTP (письма самому себе),
// а хост выводится из SMTP-сервера (smtp.gmail.com -> imap.gmail.com).
// Удаляются только письма с меткой [CRM-BACKUP] в начале темы и старше
// срока хранения; в Gmail и почтах с «Корзиной» -- переносом в корзину.

export const BACKUP_SUBJECT_TAG = "[CRM-BACKUP]";

// Gmail режет вложения больше 25 МБ (после base64 файл растёт на треть).
export const MAX_ATTACHMENT_BYTES = 18 * 1024 * 1024;

function imapConfig() {
  const smtpHost = cfg("smtp_host");
  const host = cfg("imap_host") || (/^smtp\./i.test(smtpHost) ? smtpHost.replace(/^smtp\./i, "imap.") : "");
  const user = cfg("imap_user") || cfg("smtp_user");
  const pass = cfg("imap_pass") || cfg("smtp_pass");
  const port = Number(cfg("imap_port")) || 993;
  return host && user && pass ? { host, user, pass, port } : null;
}

export function imapConfigured(): boolean {
  return imapConfig() !== null;
}

export async function sendBackupMail(opts: {
  to: string;
  company: string | null;
  day: string;
  fileName: string;
  bytes: Uint8Array;
  downloadUrl?: string;
  summary: string;
}): Promise<void> {
  const smtp = smtpSettings();
  const transporter = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    auth: { user: smtp.user, pass: smtp.pass },
  });
  const from = smtp.from;
  const [y, m, d] = opts.day.split("-");
  const company = opts.company?.trim() || "CRM";
  const attach = !opts.downloadUrl;
  const text = [
    `Резервная копия базы CRM «${company}» за ${d}.${m}.${y}.`,
    opts.summary,
    "",
    attach
      ? `Файл ${opts.fileName} во вложении.`
      : `Файл больше лимита почты. Скачать (ссылка действует 7 дней): ${opts.downloadUrl}`,
    "Архив зашифрован (AES-256). Открыть: 7-Zip, WinRAR или архиватор Windows -- пароль = пароль бэкапа из Настройки -> Подключения (в письме его нет).",
    "Восстановить: CRM -> Настройки -> Данные -> Восстановление из файла.",
    "",
    "Письма с бэкапами старше срока хранения удаляются автоматически.",
  ].join("\n");

  await transporter.sendMail({
    from: `${company} <${from}>`,
    to: opts.to,
    subject: `${BACKUP_SUBJECT_TAG} ${company} ${d}.${m}.${y}`,
    text,
    headers: { "X-CRM-Backup": "1" },
    attachments: attach
      ? [{ filename: opts.fileName, content: Buffer.from(opts.bytes), contentType: "application/zip" }]
      : [],
  });
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: нет ответа ${ms / 1000} с`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

/** Удаляет письма-бэкапы старше keepDays дней. Возвращает, сколько убрано. */
export async function cleanupBackupMail(keepDays: number): Promise<number> {
  const imap = imapConfig();
  if (!imap) throw new Error("IMAP не настроен (Настройки -> Подключения -> Почта: сервер IMAP или SMTP вида smtp.*, логин и пароль)");
  const client = new ImapFlow({
    host: imap.host,
    port: imap.port,
    secure: imap.port === 993,
    auth: { user: imap.user, pass: imap.pass },
    logger: false,
  });
  const work = async () => {
    await client.connect();
    try {
      const boxes = await client.list();
      const all = boxes.find((b) => b.specialUse === "\\All");
      const trash = boxes.find((b) => b.specialUse === "\\Trash");
      const sent = boxes.find((b) => b.specialUse === "\\Sent");
      // Gmail: «Вся почта» видит и входящие, и отправленные -- одно письмо
      // один раз. Остальные: Входящие + Отправленные.
      const scan = all ? [all.path] : ["INBOX", ...(sent ? [sent.path] : [])];
      const before = new Date(Date.now() - keepDays * 86_400_000);
      let removed = 0;
      for (const path of scan) {
        const lock = await client.getMailboxLock(path);
        try {
          const found = await client.search({ subject: BACKUP_SUBJECT_TAG, before }, { uid: true });
          if (!found || found.length === 0) continue;
          // Поиск по теме у почтовиков приблизительный -- проверяем тему сами.
          const ours: number[] = [];
          for await (const msg of client.fetch(found, { envelope: true }, { uid: true })) {
            if (msg.envelope?.subject?.startsWith(BACKUP_SUBJECT_TAG)) ours.push(msg.uid);
          }
          if (ours.length === 0) continue;
          if (trash && trash.path !== path) await client.messageMove(ours, trash.path, { uid: true });
          else await client.messageDelete(ours, { uid: true });
          removed += ours.length;
        } finally {
          lock.release();
        }
      }
      return removed;
    } finally {
      await client.logout().catch(() => undefined);
    }
  };
  return withTimeout(work(), 90_000, "IMAP");
}
