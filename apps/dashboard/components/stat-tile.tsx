import type { LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import { Card, CardContent } from "@/components/ui/card";

export function StatTile({
  label,
  value,
  icon: Icon,
  tone = "default",
  hint,
}: {
  label: string;
  value: React.ReactNode;
  icon?: LucideIcon;
  tone?: "default" | "success" | "warning" | "destructive";
  hint?: string;
}) {
  return (
    <Card className="py-5">
      <CardContent className="flex items-center gap-4 px-5">
        {Icon && (
          <div
            className={cn(
              "flex size-10 shrink-0 items-center justify-center rounded-lg",
              tone === "default" && "bg-primary/12 text-primary",
              tone === "success" && "bg-success/15 text-success",
              tone === "warning" && "bg-warning/15 text-warning",
              tone === "destructive" && "bg-destructive/15 text-destructive",
            )}
          >
            <Icon className="size-5" />
          </div>
        )}
        <div className="min-w-0">
          <p className="text-muted-foreground text-xs font-medium">{label}</p>
          <p
            className={cn(
              "truncate text-xl font-semibold tabular-nums",
              tone === "destructive" && "text-destructive",
              tone === "warning" && "text-warning",
            )}
          >
            {value}
          </p>
          {hint && <p className="text-muted-foreground truncate text-xs">{hint}</p>}
        </div>
      </CardContent>
    </Card>
  );
}
