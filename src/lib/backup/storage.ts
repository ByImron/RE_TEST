import type { ServiceClient } from "@/lib/supabase/serviceClient";
import { BackupError } from "@/lib/backup/archive";

// Приватный бакет crm-backups (блок 089): видит только админ, ссылки на
// скачивание -- подписанные и временные.
//   nightly/         -- ночные копии
//   manual/          -- «Сделать бэкап сейчас»
//   before-restore/  -- что было в базе перед восстановлением
//   uploads/         -- файлы, загруженные для восстановления (живут сутки)

export const BACKUP_BUCKET = "crm-backups";
export const BACKUP_FOLDERS = ["nightly", "manual", "before-restore"] as const;
export type BackupFolder = (typeof BACKUP_FOLDERS)[number];

export type StoredBackup = {
  path: string;
  folder: string;
  name: string;
  created_at: string | null;
  size: number | null;
};

export function isBackupPath(path: string): boolean {
  return /^(nightly|manual|before-restore|uploads)\/[A-Za-z0-9._-]+\.zip$/.test(path);
}

export async function uploadBackup(supabase: ServiceClient, path: string, bytes: Uint8Array): Promise<void> {
  const { error } = await supabase.storage
    .from(BACKUP_BUCKET)
    .upload(path, new Blob([bytes as BlobPart], { type: "application/zip" }), { contentType: "application/zip", upsert: false });
  if (error) throw new BackupError(`Хранилище: ${error.message}`, "other");
}

export async function downloadBackup(supabase: ServiceClient, path: string): Promise<Uint8Array> {
  if (!isBackupPath(path)) throw new BackupError("Неверный путь к файлу бэкапа", "bad_file");
  const { data, error } = await supabase.storage.from(BACKUP_BUCKET).download(path);
  if (error || !data) throw new BackupError(`Файл не найден в хранилище: ${error?.message ?? path}`, "bad_file");
  return new Uint8Array(await data.arrayBuffer());
}

async function listFolder(supabase: ServiceClient, folder: string): Promise<StoredBackup[]> {
  const { data, error } = await supabase.storage
    .from(BACKUP_BUCKET)
    .list(folder, { limit: 1000, sortBy: { column: "created_at", order: "desc" } });
  if (error) throw new BackupError(`Хранилище: ${error.message}`, "other");
  return (data ?? [])
    .filter((f) => f.name.endsWith(".zip"))
    .map((f) => ({
      path: `${folder}/${f.name}`,
      folder,
      name: f.name,
      created_at: f.created_at ?? null,
      size: (f.metadata as { size?: number } | null)?.size ?? null,
    }));
}

export async function listBackups(supabase: ServiceClient): Promise<StoredBackup[]> {
  const all = (await Promise.all(BACKUP_FOLDERS.map((f) => listFolder(supabase, f)))).flat();
  return all.sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
}

export async function signedBackupUrl(supabase: ServiceClient, path: string, seconds: number): Promise<string> {
  if (!isBackupPath(path)) throw new BackupError("Неверный путь к файлу бэкапа", "bad_file");
  const name = path.split("/").pop()!;
  const { data, error } = await supabase.storage.from(BACKUP_BUCKET).createSignedUrl(path, seconds, { download: name });
  if (error || !data) throw new BackupError(`Ссылка: ${error?.message ?? "нет ответа"}`, "other");
  return data.signedUrl;
}

/** Копии старше keepDays дней (загрузки для восстановления -- старше суток). */
export async function removeOldBackups(supabase: ServiceClient, keepDays: number): Promise<number> {
  const now = Date.now();
  const old: string[] = [];
  for (const folder of [...BACKUP_FOLDERS, "uploads"]) {
    const limitMs = (folder === "uploads" ? 1 : keepDays) * 86_400_000;
    for (const f of await listFolder(supabase, folder)) {
      if (f.created_at && now - Date.parse(f.created_at) > limitMs) old.push(f.path);
    }
  }
  if (old.length === 0) return 0;
  const { error } = await supabase.storage.from(BACKUP_BUCKET).remove(old);
  if (error) throw new BackupError(`Хранилище: ${error.message}`, "other");
  return old.length;
}

export async function removeBackup(supabase: ServiceClient, path: string): Promise<void> {
  if (!isBackupPath(path)) throw new BackupError("Неверный путь к файлу бэкапа", "bad_file");
  const { error } = await supabase.storage.from(BACKUP_BUCKET).remove([path]);
  if (error) throw new BackupError(`Хранилище: ${error.message}`, "other");
}
