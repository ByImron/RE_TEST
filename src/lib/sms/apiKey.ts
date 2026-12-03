import type { ServiceClient } from "@/lib/supabase/serviceClient";

// The SMS gateway key lives in crm.settings_secrets (block 090), a table only
// admins and the service role can read -- not in crm.settings, which every
// employee's browser loads. Server code reads it here, with the service
// client.
//
// Before block 090 is applied the key is still a column of crm.settings, so a
// database that has not been updated yet falls back to that column: code
// deployed ahead of the SQL keeps sending.
export async function readSmsApiKey(supabase: ServiceClient): Promise<string | null> {
  const secret = await supabase.from("settings_secrets").select("sms_api_key").maybeSingle();
  if (!secret.error) return nonEmpty(secret.data?.sms_api_key);
  const legacy = await supabase.from("settings").select("sms_api_key").maybeSingle();
  return legacy.error ? null : nonEmpty(legacy.data?.sms_api_key);
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
