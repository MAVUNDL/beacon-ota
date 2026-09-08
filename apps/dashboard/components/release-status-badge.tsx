import type { ReleaseStatus } from "@beacon/shared";

import { Badge } from "@/components/ui/badge";

const STATUS_VARIANT: Record<ReleaseStatus, "success" | "secondary" | "destructive" | "outline" | "warning"> = {
  active: "success",
  paused: "secondary",
  rolled_back: "destructive",
  disabled: "outline",
  pending_approval: "warning",
  scheduled: "warning",
};

const STATUS_LABEL: Record<ReleaseStatus, string> = {
  active: "Active",
  paused: "Paused",
  rolled_back: "Rolled back",
  disabled: "Disabled",
  pending_approval: "Pending approval",
  scheduled: "Scheduled",
};

export function ReleaseStatusBadge({ status }: { status: ReleaseStatus }) {
  return <Badge variant={STATUS_VARIANT[status]}>{STATUS_LABEL[status]}</Badge>;
}
