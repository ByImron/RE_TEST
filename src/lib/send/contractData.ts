import { getServiceClient, requireUser, type ServiceClient } from "@/lib/supabase/serviceClient";

export { getServiceClient, requireUser };

export type ContractSendData = {
  id: string;
  number: string | null;
  amount: number;
  paid_amount: number;
  currency: string;
  signed_date: string | null;
  client: { name: string; phone: string | null; email: string | null } | null;
  object: { name: string; building_id?: string | null } | null;
};

export type PaymentSendData = {
  id: string;
  due_date: string;
  amount: number;
  paid: boolean;
  paid_date: string | null;
};

export type CompanySettings = {
  company_name: string | null;
  company_logo_url: string | null;
};

export async function fetchContract(
  supabase: ServiceClient,
  contractId: string
): Promise<ContractSendData | null> {
  const { data } = await supabase
    .from("contracts")
    .select(
      "id, number, amount, paid_amount, currency, signed_date, client:clients(name, phone, email), object:objects(name, building_id)"
    )
    .eq("id", contractId)
    .maybeSingle();
  return (data as unknown as ContractSendData) ?? null;
}

export async function fetchPayment(
  supabase: ServiceClient,
  paymentId: string
): Promise<PaymentSendData | null> {
  const { data } = await supabase
    .from("contract_payments")
    .select("id, due_date, amount, paid, paid_date")
    .eq("id", paymentId)
    .maybeSingle();
  return (data as unknown as PaymentSendData) ?? null;
}

// The name and logo the message goes out under: those of the legal entity
// that owns the building (a subsidiary branch has its own, block 095).
export async function fetchSettings(
  supabase: ServiceClient,
  buildingId?: string | null
): Promise<CompanySettings> {
  const own = await supabase.rpc("building_company", { p_building: buildingId ?? null });
  if (!own.error && own.data && typeof own.data === "object") {
    const row = own.data as Record<string, unknown>;
    return {
      company_name: typeof row.company_name === "string" ? row.company_name : null,
      company_logo_url: typeof row.company_logo_url === "string" ? row.company_logo_url : null,
    };
  }
  // A database without block 095.
  const { data } = await supabase
    .from("settings")
    .select("company_name, company_logo_url")
    .maybeSingle();
  return (data as unknown as CompanySettings) ?? { company_name: null, company_logo_url: null };
}

// Best-effort E.164 normalization for Tajik numbers: strips everything but
// digits, and prefixes the 992 country code onto bare 9-digit local numbers.
export function normalizePhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.startsWith("992")) return `+${digits}`;
  if (digits.length === 9) return `+992${digits}`;
  return digits.startsWith("+") ? digits : `+${digits}`;
}
