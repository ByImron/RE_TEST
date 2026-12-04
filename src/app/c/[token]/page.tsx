import type { Metadata } from "next";
import { PortalView } from "@/components/portal/PortalView";

// A client's cabinet (block 097). Outside the (app) group: no staff shell, no
// staff session. Who the visitor is gets settled by /api/portal (link + SMS
// code); this page only carries the link token to it.
export const metadata: Metadata = {
  title: "Личный кабинет",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

export default async function ClientCabinetPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <PortalView token={token} />;
}
