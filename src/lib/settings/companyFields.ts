import type { Settings } from "./types";

// A branch can be a subsidiary with its own legal entity (block 095): its own
// name, logo, director, city, address and bank details. The database decides
// whose requisites apply -- crm.building_company / crm.my_company return the
// branch's own set when it has one and the parent company's otherwise, never
// a mix (a subsidiary's contract must not carry the parent's bank account).

export const COMPANY_FIELDS = [
  "company_name",
  "company_director",
  "company_address",
  "company_city",
  "company_bank_details",
  "company_logo_url",
] as const;

export type CompanyFields = Pick<Settings, (typeof COMPANY_FIELDS)[number]>;
export type CompanyProfile = CompanyFields & { own: boolean };

export function readCompanyProfile(row: unknown): CompanyProfile | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const out = { own: r.own === true } as CompanyProfile;
  for (const k of COMPANY_FIELDS) out[k] = typeof r[k] === "string" ? (r[k] as string) : null;
  return out;
}

export function withCompany(settings: Settings, company: CompanyProfile | null): Settings {
  if (!company) return settings;
  const next = { ...settings };
  for (const k of COMPANY_FIELDS) next[k] = company[k];
  return next;
}
