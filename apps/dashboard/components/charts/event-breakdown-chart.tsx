"use client";

import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { DeploymentEventType } from "@beacon/shared";

type Point = { eventType: DeploymentEventType; count: number };

const EVENT_LABEL: Record<DeploymentEventType, string> = {
  check: "Check",
  download_start: "Download start",
  download_complete: "Download complete",
  download_failed: "Download failed",
  apply_success: "Apply success",
  apply_fail: "Apply fail",
  rollback_auto: "Auto rollback",
  rollback_manual: "Manual rollback",
  crash_detected: "Crash detected",
};

const EVENT_COLOR: Record<DeploymentEventType, string> = {
  check: "var(--chart-2)",
  download_start: "var(--chart-2)",
  download_complete: "var(--chart-3)",
  download_failed: "var(--chart-4)",
  apply_success: "var(--chart-3)",
  apply_fail: "var(--chart-5)",
  rollback_auto: "var(--chart-5)",
  rollback_manual: "var(--chart-4)",
  crash_detected: "var(--chart-5)",
};

export function EventBreakdownChart({ data }: { data: Point[] }) {
  if (data.length === 0) {
    return (
      <div className="text-muted-foreground flex h-64 items-center justify-center text-sm">
        No events reported for this release yet.
      </div>
    );
  }

  const chartData = data.map((d) => ({ ...d, label: EVENT_LABEL[d.eventType] ?? d.eventType }));

  return (
    <ResponsiveContainer width="100%" height={260}>
      <BarChart data={chartData} layout="vertical" margin={{ top: 8, right: 16, left: 8, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
        <XAxis type="number" tickLine={false} axisLine={false} fontSize={12} stroke="var(--muted-foreground)" allowDecimals={false} />
        <YAxis
          type="category"
          dataKey="label"
          tickLine={false}
          axisLine={false}
          fontSize={12}
          width={110}
          stroke="var(--muted-foreground)"
        />
        <Tooltip
          cursor={{ fill: "var(--muted)" }}
          contentStyle={{
            background: "var(--popover)",
            border: "1px solid var(--border)",
            borderRadius: 8,
            fontSize: 12,
            color: "var(--popover-foreground)",
          }}
        />
        <Bar dataKey="count" radius={[0, 6, 6, 0]}>
          {chartData.map((entry) => (
            <Cell key={entry.eventType} fill={EVENT_COLOR[entry.eventType] ?? "var(--chart-1)"} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
