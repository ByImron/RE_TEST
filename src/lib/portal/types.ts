import type { Currency } from "@/lib/currency";

// What crm.portal_statement() (block 097) returns -- everything a client sees
// in the cabinet, and nothing else.

export type PortalScheduleRow = { date: string; amount: number; left: number };
export type PortalReceipt = { date: string; amount: number };

export type PortalContract = {
  number: string | null;
  signed_date: string | null;
  status: "active" | "completed";
  payment_type: string | null;
  currency: Currency;
  amount: number;
  paid: number;
  remaining: number;
  overdue: number;
  company: string | null;
  object: {
    name: string | null;
    building: string | null;
    address: string | null;
    floor: number | null;
    rooms: number | null;
    area: number | null;
    block: string | null;
  };
  schedule: PortalScheduleRow[];
  receipts: PortalReceipt[];
};

export type PortalStatement = {
  client: string | null;
  company: { name: string | null; logo: string | null; address: string | null; city: string | null } | null;
  today: string;
  contracts: PortalContract[];
};

// Answers of /api/portal.
export type PortalReply =
  | { status: "ok"; statement: PortalStatement }
  | { status: "need_code" }
  | { status: "sent"; phone: string }
  | { status: "verified" }
  | { status: "wrong"; left: number }
  | { status: "expired" }
  | { status: "rate"; wait: number }
  | { status: "locked"; wait: number }
  | { status: "no_phone" }
  | { status: "sms_failed" }
  | { status: "invalid" }
  | { status: "error" };
