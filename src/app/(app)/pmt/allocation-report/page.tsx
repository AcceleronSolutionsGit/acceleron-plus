import React from "react";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { AllocationReportClient } from "./AllocationReportClient";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Allocation Report | PMT",
};

export default async function AllocationReportPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  const isAdmin = session.role === "admin" || Boolean(session.additionalRoles?.includes("admin"));
  const isPm =
    session.role === "pm" ||
    Boolean(session.additionalRoles?.includes("pm")) ||
    session.roleCode === "delivery_manager" ||
    Boolean(session.additionalRoleCodes?.some((c) => /delivery.?manager|pm|project_manager/i.test(c)));

  if (!isAdmin && !isPm) {
    redirect("/pmt");
  }

  return <AllocationReportClient isAdmin={isAdmin} />;
}
