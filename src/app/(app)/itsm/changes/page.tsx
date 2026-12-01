import React from "react";
import { getChangeRequests } from "@/lib/api";
import { ChangesClient } from "./ChangesClient";

export const dynamic = "force-dynamic";

export default async function ChangesPage() {
  const changes = await getChangeRequests();

  return <ChangesClient changes={changes} />;
}
