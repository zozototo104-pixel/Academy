"use client";

import { useState } from "react";
import { ResearcherPortalTab } from "@/components/aact/ResearcherPortalTab";
import { PaymentsTab } from "@/components/aact/DashboardExtras";

export function ResearchCounter() {
  const [payment, open] = useState<{ invoice?: string }>();
  if (payment) return <>
    <button type="button" className="mb-3 min-h-11 rounded-xl bg-teal-800 px-4 text-white"
      onClick={() => open(undefined)}>العودة إلى بوابة الباحث</button>
    <PaymentsTab requestedInvoice={payment.invoice}/>
  </>;
  return <ResearcherPortalTab onOpenPayments={invoice => open({ invoice })}/>;
}
