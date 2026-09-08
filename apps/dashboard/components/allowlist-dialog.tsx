"use client";

import * as React from "react";
import { Loader2, Plus, ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";

import { api, ApiError } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

/**
 * Manages a release's canary/QA device allowlist (`GET/POST /releases/:id/allowlist`,
 * `DELETE /releases/:id/allowlist/:deviceId` — see `packages/server/src/lib/rolloutRules.ts` and
 * `@beacon/core`'s `isReleaseAvailableToDevice`). Deliberately its own small dialog rather than a
 * tab or an inline section on the release page: this is an occasional, narrow operation (add a
 * handful of QA devices, remove them later) that doesn't need permanent page real estate the way
 * the rollout slider or the release's own status does.
 */
export function AllowlistDialog({ releaseId, releaseLabel }: { releaseId: string; releaseLabel: number }) {
  const [open, setOpen] = React.useState(false);
  const [newDeviceId, setNewDeviceId] = React.useState("");
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [removingId, setRemovingId] = React.useState<string | null>(null);

  const { data, isLoading, refetch } = useApiQuery(() => api.releases.allowlist.list(releaseId), [releaseId]);
  const deviceIds = data?.deviceIds ?? [];

  async function onAdd(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newDeviceId.trim();
    if (!trimmed) return;
    setIsSubmitting(true);
    try {
      await api.releases.allowlist.add(releaseId, [trimmed]);
      toast.success(`Added ${trimmed} to release #${releaseLabel}'s allowlist`);
      setNewDeviceId("");
      refetch();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not add device");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function onRemove(deviceId: string) {
    setRemovingId(deviceId);
    try {
      await api.releases.allowlist.remove(releaseId, deviceId);
      toast.success(`Removed ${deviceId} from the allowlist`);
      refetch();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not remove device");
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <ShieldCheck /> Canary allowlist{deviceIds.length > 0 ? ` (${deviceIds.length})` : ""}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Canary allowlist — release #{releaseLabel}</DialogTitle>
          <DialogDescription>
            Devices listed here always receive this release, even at 0% rollout — a genuinely
            hidden canary, not just an early slice of the percentage rollout. Use the exact device
            id reported by <code className="text-xs">checkForUpdate()</code> (visible on the
            app&apos;s Devices tab).
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={onAdd} className="flex gap-2">
          <Input
            placeholder="Device id"
            value={newDeviceId}
            onChange={(e) => setNewDeviceId(e.target.value)}
            className="font-mono text-sm"
          />
          <Button type="submit" disabled={isSubmitting || !newDeviceId.trim()}>
            {isSubmitting ? <Loader2 className="animate-spin" /> : <Plus />}
            Add
          </Button>
        </form>

        <div className="grid max-h-64 gap-2 overflow-y-auto">
          {isLoading && <p className="text-muted-foreground text-sm">Loading…</p>}
          {!isLoading && deviceIds.length === 0 && (
            <p className="text-muted-foreground py-4 text-center text-sm">No devices allowlisted yet.</p>
          )}
          {deviceIds.map((id) => (
            <div key={id} className="bg-muted/40 flex items-center justify-between rounded-md border px-3 py-2">
              <span className="font-mono text-sm">{id}</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onRemove(id)}
                disabled={removingId === id}
                aria-label={`Remove ${id}`}
              >
                {removingId === id ? <Loader2 className="animate-spin" /> : <X />}
              </Button>
            </div>
          ))}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
