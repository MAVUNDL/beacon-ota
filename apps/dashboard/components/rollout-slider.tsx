"use client";

import * as React from "react";
import { toast } from "sonner";

import { api, ApiError } from "@/lib/api";
import { useDebouncedCallback } from "@/lib/use-debounced-callback";
import { Slider } from "@/components/ui/slider";

/** Rollout percentage slider that PATCHes the release after `debounceMs` of inactivity. */
export function RolloutSlider({
  releaseId,
  initialValue,
  disabled,
  onChanged,
  className,
  debounceMs = 500,
}: {
  releaseId: string;
  initialValue: number;
  disabled?: boolean;
  onChanged?: (value: number) => void;
  className?: string;
  debounceMs?: number;
}) {
  const [value, setValue] = React.useState(initialValue);
  const [isSaving, setIsSaving] = React.useState(false);

  React.useEffect(() => setValue(initialValue), [initialValue]);

  const commit = useDebouncedCallback(async (next: number) => {
    setIsSaving(true);
    try {
      await api.releases.update(releaseId, { rolloutPercentage: next });
      onChanged?.(next);
      toast.success(`Rollout set to ${next}%`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not update rollout");
      setValue(initialValue);
    } finally {
      setIsSaving(false);
    }
  }, debounceMs);

  return (
    <div className={className}>
      <div className="mb-1.5 flex items-center justify-between text-xs">
        <span className="text-muted-foreground">Rollout</span>
        <span className="font-medium tabular-nums">
          {value}% {isSaving && <span className="text-muted-foreground">saving…</span>}
        </span>
      </div>
      <Slider
        value={[value]}
        max={100}
        step={5}
        disabled={disabled}
        onValueChange={([v]) => {
          setValue(v);
          commit(v);
        }}
      />
    </div>
  );
}
