"use client";

import * as React from "react";
import { CheckCircle2, Clock, Plus, XCircle } from "lucide-react";
import { toast } from "sonner";

import { api, ApiError } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { formatDateTime } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const STATUS_META = {
  pending: { label: "Pending", variant: "secondary" as const, icon: Clock },
  passed: { label: "Passed", variant: "success" as const, icon: CheckCircle2 },
  failed: { label: "Failed", variant: "destructive" as const, icon: XCircle },
};

export function QaTestLab({ releaseId }: { releaseId: string }) {
  const { data, isLoading, refetch } = useApiQuery(() => api.releases.qaSessions.list(releaseId), [releaseId]);
  const [testerDeviceId, setTesterDeviceId] = React.useState("");
  const [isCreating, setIsCreating] = React.useState(false);
  const [updatingId, setUpdatingId] = React.useState<string | null>(null);

  async function createSession(e: React.FormEvent) {
    e.preventDefault();
    if (!testerDeviceId.trim()) return;
    setIsCreating(true);
    try {
      await api.releases.qaSessions.create(releaseId, { testerDeviceId: testerDeviceId.trim() });
      setTesterDeviceId("");
      refetch();
      toast.success("QA session created");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not create QA session");
    } finally {
      setIsCreating(false);
    }
  }

  async function setStatus(sessionId: string, status: "passed" | "failed") {
    setUpdatingId(sessionId);
    try {
      await api.qaSessions.update(sessionId, { status });
      refetch();
      toast.success(`Marked as ${status}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not update QA session");
    } finally {
      setUpdatingId(null);
    }
  }

  return (
    <Card className="py-0">
      <CardContent className="grid gap-4 px-5 py-5">
        <div>
          <h3 className="text-sm font-semibold">QA Test Lab</h3>
          <p className="text-muted-foreground text-xs">
            Testers can load this release directly (bypassing rollout %) and record a pass/fail verdict before you ramp
            rollout up for everyone.
          </p>
        </div>

        <form onSubmit={createSession} className="flex gap-2">
          <Input
            placeholder="Tester device id"
            value={testerDeviceId}
            onChange={(e) => setTesterDeviceId(e.target.value)}
          />
          <Button type="submit" disabled={isCreating || !testerDeviceId.trim()}>
            <Plus /> Add session
          </Button>
        </form>

        {isLoading && <Skeleton className="h-32" />}

        {!isLoading && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Tester device</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Feedback</TableHead>
                <TableHead>Started</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {(data?.qaSessions.length ?? 0) === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="text-muted-foreground h-20 text-center">
                    No QA sessions yet.
                  </TableCell>
                </TableRow>
              )}
              {data?.qaSessions.map((session) => {
                const meta = STATUS_META[session.status];
                const Icon = meta.icon;
                return (
                  <TableRow key={session.id}>
                    <TableCell className="font-mono text-xs">{session.testerDeviceId}</TableCell>
                    <TableCell>
                      <Badge variant={meta.variant}>
                        <Icon /> {meta.label}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground max-w-56 truncate text-sm">
                      {session.feedback ?? "—"}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-sm">{formatDateTime(session.createdAt)}</TableCell>
                    <TableCell className="flex justify-end gap-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={updatingId === session.id || session.status === "passed"}
                        onClick={() => setStatus(session.id, "passed")}
                      >
                        Pass
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={updatingId === session.id || session.status === "failed"}
                        onClick={() => setStatus(session.id, "failed")}
                      >
                        Fail
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
