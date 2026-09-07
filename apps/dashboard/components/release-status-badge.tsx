import type { ReleaseStatus } from "@beacon/shared";

import { Badge } from "@/components/ui/badge";

const STATUS_VARIANT: Record<ReleaseStatus, "success" | "secondary" | "destructive" | "outline"> = {
  active: "success",
  paused: "secondary",
  rolled_back: "destructive",
  disabled: "outline",
};

const STATUS_LABEL: Record<ReleaseStatus, string> = {
  active: "Active",
  paused: "Paused",
  rolled_back: "Rolled back",
  disabled: "Disabled",
};

export function ReleaseStatusBadge({ status }: { status: ReleaseStatus }) {
  return <Badge variant={STATUS_VARIANT[status]}>{STATUS_LABEL[status]}</Badge>;
}
