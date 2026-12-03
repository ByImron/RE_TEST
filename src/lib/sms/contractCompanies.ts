import type { ServiceClient } from "@/lib/supabase/serviceClient";

export type ContractCompany = { name: string | null; sender: string | null };

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);

// Per contract: the name and SMS sender of the legal entity that owns its
// building -- a subsidiary branch writes to its clients under its own name
// (block 095; the sender falls back to the company's when the branch has
// none). An empty map on a database without block 095: callers then use the
// company settings as before.
export async function contractCompanies(
  supabase: ServiceClient,
  contractIds: string[]
): Promise<Map<string, ContractCompany>> {
  const out = new Map<string, ContractCompany>();
  if (contractIds.length === 0) return out;
  const { data, error } = await supabase.rpc("contracts_company", { p_ids: contractIds });
  if (error || !Array.isArray(data)) return out;
  for (const row of data as { contract_id: string; company: Record<string, unknown> | null }[]) {
    const c = row.company ?? {};
    out.set(row.contract_id, { name: str(c.company_name), sender: str(c.sms_sender_name) });
  }
  return out;
}
