"use client";

import * as React from "react";
import Link from "next/link";
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
} from "@tanstack/react-table";
import type { Release } from "@beacon/shared";
import { RotateCcw } from "lucide-react";
import { toast } from "sonner";

import { api, ApiError, type ReleaseWithAuthor } from "@/lib/api";
import { formatDateTime } from "@/lib/utils";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ReleaseStatusBadge } from "@/components/release-status-badge";
import { RolloutSlider } from "@/components/rollout-slider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export function ReleaseTable({
  appId,
  channelId,
  releases,
  onChanged,
}: {
  appId: string;
  channelId: string;
  releases: ReleaseWithAuthor[];
  onChanged: () => void;
}) {
  const [rollbackTarget, setRollbackTarget] = React.useState<ReleaseWithAuthor | null>(null);
  const [isRollingBack, setIsRollingBack] = React.useState(false);

  async function confirmRollback() {
    if (!rollbackTarget) return;
    setIsRollingBack(true);
    try {
      const { recoveryRelease } = await api.releases.rollback(rollbackTarget.id);
      toast.success(
        recoveryRelease
          ? `Rolled back #${rollbackTarget.label} — self-healed as #${recoveryRelease.label}, ` +
              "affected devices recover on their next check."
          : `Release #${rollbackTarget.label} rolled back — no earlier release to auto-recover to.`,
      );
      setRollbackTarget(null);
      onChanged();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not roll back release");
    } finally {
      setIsRollingBack(false);
    }
  }

  const columns = React.useMemo<ColumnDef<ReleaseWithAuthor>[]>(
    () => [
      {
        accessorKey: "label",
        header: "Release",
        cell: ({ row }) => (
          <Link
            href={`/apps/${appId}/channels/${channelId}/releases/${row.original.id}`}
            className="font-mono text-sm font-semibold hover:underline"
          >
            #{row.original.label}
          </Link>
        ),
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <ReleaseStatusBadge status={row.original.status} />,
      },
      {
        accessorKey: "rolloutPercentage",
        header: "Rollout",
        cell: ({ row }) => (
          <RolloutSlider
            releaseId={row.original.id}
            initialValue={row.original.rolloutPercentage}
            disabled={
              row.original.status === "rolled_back" ||
              row.original.status === "disabled" ||
              row.original.status === "pending_approval" ||
              row.original.status === "scheduled"
            }
            onChanged={onChanged}
            className="w-40"
          />
        ),
      },
      {
        accessorKey: "isMandatory",
        header: "Mandatory",
        cell: ({ row }) =>
          row.original.isMandatory ? <Badge variant="warning">Mandatory</Badge> : <span className="text-muted-foreground text-sm">—</span>,
      },
      {
        accessorKey: "targetAppVersion",
        header: "Targets",
        cell: ({ row }) => <span className="text-muted-foreground text-sm">{row.original.targetAppVersion}</span>,
      },
      {
        accessorKey: "authorName",
        header: "Author",
        cell: ({ row }) =>
          row.original.ciKeyName ? (
            // A CI-created release also has authorName: null (no dashboard/CLI session behind
            // it) — this is what distinguishes "a pipeline shipped this" from that same null
            // shape on, say, a crash-triggered auto-rollback.
            <Badge variant="outline" title={`Deployed by the "${row.original.ciKeyName}" CI key`}>
              CI · {row.original.ciKeyName}
            </Badge>
          ) : (
            <span className="text-muted-foreground text-sm">{row.original.authorName ?? "—"}</span>
          ),
      },
      {
        accessorKey: "createdAt",
        header: "Created",
        cell: ({ row }) => <span className="text-muted-foreground text-sm">{formatDateTime(row.original.createdAt)}</span>,
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => (
          <Button
            variant="ghost"
            size="sm"
            disabled={
              row.original.status === "rolled_back" ||
              row.original.status === "pending_approval" ||
              row.original.status === "scheduled"
            }
            onClick={() => setRollbackTarget(row.original)}
          >
            <RotateCcw /> Rollback
          </Button>
        ),
      },
    ],
    [appId, channelId, onChanged],
  );

  const table = useReactTable({ data: releases, columns, getCoreRowModel: getCoreRowModel() });

  return (
    <>
      <Table>
        <TableHeader>
          {table.getHeaderGroups().map((headerGroup) => (
            <TableRow key={headerGroup.id}>
              {headerGroup.headers.map((header) => (
                <TableHead key={header.id}>
                  {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.length === 0 && (
            <TableRow>
              <TableCell colSpan={columns.length} className="text-muted-foreground h-24 text-center">
                No releases yet.
              </TableCell>
            </TableRow>
          )}
          {table.getRowModel().rows.map((row) => (
            <TableRow key={row.id}>
              {row.getVisibleCells().map((cell) => (
                <TableCell key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <ConfirmDialog
        open={!!rollbackTarget}
        onOpenChange={(open) => !open && setRollbackTarget(null)}
        title={`Roll back release #${rollbackTarget?.label}?`}
        description="This immediately sets rollout to 0% and marks the release as rolled back. Devices already on it will fall back to the last good release on their next check-in."
        confirmLabel="Roll back"
        destructive
        isLoading={isRollingBack}
        onConfirm={confirmRollback}
      />
    </>
  );
}
