"use client";

import * as React from "react";
import { Loader2, Plus, UploadCloud, FileArchive, X } from "lucide-react";
import { toast } from "sonner";

import { api, ApiError } from "@/lib/api";
import { cn, formatBytes } from "@/lib/utils";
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
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

export function NewReleaseDialog({ channelId, onCreated }: { channelId: string; onCreated: () => void }) {
  const [open, setOpen] = React.useState(false);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [isDragging, setIsDragging] = React.useState(false);
  const [file, setFile] = React.useState<File | null>(null);
  const [targetAppVersion, setTargetAppVersion] = React.useState("*");
  const [isMandatory, setIsMandatory] = React.useState(false);
  const [rollout, setRollout] = React.useState(10);
  const [description, setDescription] = React.useState("");
  const [activateAt, setActivateAt] = React.useState("");
  const inputRef = React.useRef<HTMLInputElement>(null);

  function resetForm() {
    setFile(null);
    setTargetAppVersion("*");
    setIsMandatory(false);
    setRollout(10);
    setDescription("");
    setActivateAt("");
  }

  function pickFile(f: File | undefined | null) {
    if (!f) return;
    setFile(f);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) {
      toast.error("Choose a bundle file to upload");
      return;
    }
    setIsSubmitting(true);
    try {
      const formData = new FormData();
      formData.set("bundle", file);
      formData.set("targetAppVersion", targetAppVersion || "*");
      formData.set("isMandatory", String(isMandatory));
      formData.set("rolloutPercentage", String(rollout));
      if (description) formData.set("description", description);
      if (activateAt) formData.set("activateAt", new Date(activateAt).toISOString());

      await api.channels.releases.create(channelId, formData);
      toast.success("Release created");
      resetForm();
      setOpen(false);
      onCreated();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not create release");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) resetForm();
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <Plus /> New release
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Ship a new release</DialogTitle>
          <DialogDescription>
            Upload a JS bundle — Beacon will diff it against the previous release and sign it automatically.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="grid gap-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              pickFile(e.dataTransfer.files?.[0]);
            }}
            onClick={() => inputRef.current?.click()}
            className={cn(
              "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-6 py-8 text-center transition-colors",
              isDragging ? "border-primary bg-primary/5" : "border-border hover:border-primary/50",
            )}
          >
            <input
              ref={inputRef}
              type="file"
              className="hidden"
              onChange={(e) => pickFile(e.target.files?.[0])}
            />
            {file ? (
              <div className="flex items-center gap-2 text-sm">
                <FileArchive className="text-primary size-5" />
                <span className="font-medium">{file.name}</span>
                <span className="text-muted-foreground">({formatBytes(file.size)})</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setFile(null);
                  }}
                  className="text-muted-foreground hover:text-destructive ml-1"
                >
                  <X className="size-4" />
                </button>
              </div>
            ) : (
              <>
                <UploadCloud className="text-muted-foreground size-6" />
                <p className="text-sm">
                  <span className="text-primary font-medium">Click to upload</span> or drag and drop
                </p>
                <p className="text-muted-foreground text-xs">Your bundled JS file (e.g. main.jsbundle)</p>
              </>
            )}
          </div>

          <div className="grid gap-2">
            <Label htmlFor="targetAppVersion">Target app version range</Label>
            <Input
              id="targetAppVersion"
              placeholder="*"
              value={targetAppVersion}
              onChange={(e) => setTargetAppVersion(e.target.value)}
            />
          </div>

          <div className="grid gap-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="rollout">Initial rollout</Label>
              <span className="text-sm font-medium tabular-nums">{rollout}%</span>
            </div>
            <Slider id="rollout" value={[rollout]} onValueChange={([v]) => setRollout(v)} max={100} step={5} />
          </div>

          <div className="flex items-center justify-between rounded-lg border border-border/60 px-3 py-2.5">
            <div>
              <Label htmlFor="mandatory">Mandatory update</Label>
              <p className="text-muted-foreground text-xs">Devices must install this before continuing.</p>
            </div>
            <Switch id="mandatory" checked={isMandatory} onCheckedChange={setIsMandatory} />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="description">Description (optional)</Label>
            <Textarea
              id="description"
              placeholder="What changed in this release?"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="activateAt">Schedule for later (optional)</Label>
            <Input id="activateAt" type="datetime-local" value={activateAt} onChange={(e) => setActivateAt(e.target.value)} />
            <p className="text-muted-foreground text-xs">
              Leave blank to go live now (subject to any approval requirement). Set a future time and this release
              stays invisible to devices until then.
            </p>
          </div>

          <DialogFooter className="mt-2">
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting && <Loader2 className="animate-spin" />}
              Create release
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
