"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import type { Channel } from "@beacon/shared";
import { ArrowRightLeft, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { api, ApiError } from "@/lib/api";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";

/**
 * Copies an already-uploaded, already-signed release into a *different* channel of the same app
 * — "this exact build passed staging, ship the identical bytes to production" — with no re-upload
 * (see `packages/server/src/routes/releases.ts`'s `promote` handler doc for what's genuinely
 * recomputed vs. reused verbatim). Named "Promote to channel…" rather than just "Promote", to
 * stay distinct from the release page's existing "Promote to 100%" button, which does something
 * unrelated: bump this SAME release's rollout within its current channel.
 */
export function PromoteReleaseDialog({
  release,
  appId,
  currentChannelId,
  channels,
}: {
  // Only `id`/`label` are actually used here — a plain structural shape rather than `Release`
  // (or `ReleaseWithAuthor`) so this doesn't care which of those the caller happens to have.
  release: { id: string; label: number };
  appId: string;
  currentChannelId: string;
  channels: Channel[];
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [targetChannelId, setTargetChannelId] = React.useState<string | undefined>(undefined);
  const [rollout, setRollout] = React.useState(10);

  const targets = channels.filter((c) => c.id !== currentChannelId);

  React.useEffect(() => {
    if (open) {
      setTargetChannelId(targets[0]?.id);
      setRollout(10);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function onSubmit() {
    if (!targetChannelId) return;
    setIsSubmitting(true);
    try {
      const { release: promoted } = await api.releases.promote(release.id, {
        targetChannelId,
        rolloutPercentage: rollout,
      });
      const targetChannel = targets.find((c) => c.id === targetChannelId);
      toast.success(`Promoted to ${targetChannel?.name ?? "channel"} as release #${promoted.label}`);
      setOpen(false);
      router.push(`/apps/${appId}/channels/${targetChannelId}/releases/${promoted.id}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not promote release");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" disabled={targets.length === 0}>
          <ArrowRightLeft /> Promote to channel…
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Promote release #{release.label}</DialogTitle>
          <DialogDescription>
            Ships the exact same signed bytes to another channel — no re-upload, no re-signing.
            Only the binary diff (if any) is recomputed, relative to that channel&apos;s own
            history.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <div className="grid gap-2">
            <label className="text-sm font-medium">Target channel</label>
            <Select value={targetChannelId} onValueChange={setTargetChannelId}>
              <SelectTrigger>
                <SelectValue placeholder="Choose a channel" />
              </SelectTrigger>
              <SelectContent>
                {targets.map((c) => (
                  <SelectItem key={c.id} value={c.id} className="capitalize">
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-2">
            <div className="flex items-center justify-between text-sm">
              <label className="font-medium">Initial rollout</label>
              <span className="text-muted-foreground tabular-nums">{rollout}%</span>
            </div>
            <Slider value={[rollout]} max={100} step={5} onValueChange={([v]) => setRollout(v)} />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button onClick={onSubmit} disabled={isSubmitting || !targetChannelId}>
            {isSubmitting && <Loader2 className="animate-spin" />}
            Promote
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
