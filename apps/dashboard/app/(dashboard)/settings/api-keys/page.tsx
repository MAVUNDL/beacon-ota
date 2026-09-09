"use client";

import * as React from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Check, Copy, KeyRound, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { api, ApiError } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { useBreadcrumbs } from "@/lib/breadcrumb-context";
import { formatDateTime, formatRelativeDate } from "@/lib/utils";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const NewKeySchema = z.object({
  name: z.string().min(1, "Name is required"),
  // "device" (the RN SDK's check-in calls) or "ci" (a pipeline's non-interactive `beacon deploy`,
  // deliberately unable to list apps/channels or approve/reject/promote/ramp any release — see
  // examples/ci-cd/README.md) — mirrors packages/shared's ApiKeyScopeEnum.
  scope: z.enum(["device", "ci"]),
});

/**
 * The server mounts key creation/listing under `/apps/:appId/api-keys` but the handler itself
 * only scopes by orgId (the `:appId` segment is never read) — see packages/server/src/routes/
 * apps.ts. So any app in the org works as the path placeholder; we just need one app to exist.
 */
export default function ApiKeysSettingsPage() {
  useBreadcrumbs([{ label: "Settings" }, { label: "API keys" }]);

  const { data: appsData } = useApiQuery(() => api.apps.list(), []);
  const anchorAppId = appsData?.apps[0]?.id;

  const { data, isLoading, refetch } = useApiQuery(
    () => (anchorAppId ? api.apps.apiKeys.list(anchorAppId) : Promise.resolve({ apiKeys: [] })),
    [anchorAppId],
  );

  const [createOpen, setCreateOpen] = React.useState(false);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [revealedKey, setRevealedKey] = React.useState<{ name: string; key: string; scope: "device" | "ci" } | null>(null);
  const [revokeTarget, setRevokeTarget] = React.useState<{ id: string; name: string } | null>(null);
  const [isRevoking, setIsRevoking] = React.useState(false);
  const [copied, setCopied] = React.useState(false);

  const form = useForm<z.infer<typeof NewKeySchema>>({
    resolver: zodResolver(NewKeySchema),
    defaultValues: { name: "", scope: "device" },
  });

  async function onSubmit(values: z.infer<typeof NewKeySchema>) {
    if (!anchorAppId) {
      toast.error("Create an app first — API keys need at least one app to exist.");
      return;
    }
    setIsSubmitting(true);
    try {
      const { key } = await api.apps.apiKeys.create(anchorAppId, values);
      setRevealedKey({ name: values.name, key, scope: values.scope });
      form.reset({ name: "", scope: "device" });
      setCreateOpen(false);
      refetch();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not create API key");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function confirmRevoke() {
    if (!revokeTarget) return;
    setIsRevoking(true);
    try {
      await api.apps.apiKeys.revoke(revokeTarget.id);
      toast.success(`"${revokeTarget.name}" revoked`);
      setRevokeTarget(null);
      refetch();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not revoke key");
    } finally {
      setIsRevoking(false);
    }
  }

  async function copyKey() {
    if (!revealedKey) return;
    try {
      await navigator.clipboard.writeText(revealedKey.key);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Could not copy — select and copy manually");
    }
  }

  const keys = data?.apiKeys ?? [];

  return (
    <div className="grid gap-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">API keys</h1>
          <p className="text-muted-foreground text-sm">
            Device keys for the RN SDK&apos;s check-in calls, and CI/CD keys for pipeline deploys —
            see <code className="font-mono">examples/ci-cd</code> for what a CI key can and can&apos;t do.
          </p>
        </div>
        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          <DialogTrigger asChild>
            <Button>
              <Plus /> New API key
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Create an API key</DialogTitle>
              <DialogDescription>
                The full key is shown once, right after creation — copy it somewhere safe.
              </DialogDescription>
            </DialogHeader>
            <Form {...form}>
              <form onSubmit={form.handleSubmit(onSubmit)} className="grid gap-4">
                <FormField
                  control={form.control}
                  name="name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Name</FormLabel>
                      <FormControl>
                        <Input placeholder="CI pipeline" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="scope"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Scope</FormLabel>
                      <Select onValueChange={field.onChange} defaultValue={field.value}>
                        <FormControl>
                          <SelectTrigger className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="device">Device (RN SDK check-ins)</SelectItem>
                          <SelectItem value="ci">CI/CD (a pipeline&apos;s `beacon deploy`)</SelectItem>
                        </SelectContent>
                      </Select>
                      <p className="text-muted-foreground text-xs">
                        {field.value === "ci"
                          ? "Can only create releases on a channel you point it at — can't list apps/channels, approve, reject, promote, or adjust rollout."
                          : "Used by the RN SDK to check for updates and report install status."}
                      </p>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <DialogFooter className="mt-2">
                  <Button type="submit" disabled={isSubmitting}>
                    {isSubmitting && <Loader2 className="animate-spin" />}
                    Create key
                  </Button>
                </DialogFooter>
              </form>
            </Form>
          </DialogContent>
        </Dialog>
      </div>

      {isLoading && <Skeleton className="h-72" />}

      {!isLoading && (
        <Card className="py-0">
          <CardContent className="px-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Scope</TableHead>
                  <TableHead>Prefix</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead>Last used</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {keys.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="text-muted-foreground h-32 text-center">
                      <div className="flex flex-col items-center gap-2">
                        <KeyRound className="size-6 opacity-50" />
                        No API keys yet.
                      </div>
                    </TableCell>
                  </TableRow>
                )}
                {keys.map((key) => (
                  <TableRow key={key.id}>
                    <TableCell className="font-medium">{key.name}</TableCell>
                    <TableCell>
                      {key.scope === "ci" ? (
                        <Badge variant="outline">CI/CD</Badge>
                      ) : (
                        <Badge variant="secondary">Device</Badge>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{key.keyPrefix}…</TableCell>
                    <TableCell className="text-muted-foreground text-sm">{formatDateTime(key.createdAt)}</TableCell>
                    <TableCell className="text-muted-foreground text-sm">
                      {key.revokedAt ? (
                        <Badge variant="destructive">Revoked</Badge>
                      ) : (
                        formatRelativeDate(key.lastUsedAt)
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={!!key.revokedAt}
                        onClick={() => setRevokeTarget({ id: key.id, name: key.name })}
                      >
                        <Trash2 /> Revoke
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Dialog open={!!revealedKey} onOpenChange={(open) => !open && setRevealedKey(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>&ldquo;{revealedKey?.name}&rdquo; created</DialogTitle>
            <DialogDescription>
              This is the only time the full key is shown. Copy it now — Beacon never stores or displays it again.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/50 px-3 py-2.5">
            <code className="min-w-0 flex-1 truncate font-mono text-sm">{revealedKey?.key}</code>
            <Button size="icon" variant="ghost" onClick={copyKey} aria-label="Copy key">
              {copied ? <Check className="text-success" /> : <Copy />}
            </Button>
          </div>
          {revealedKey?.scope === "ci" && (
            <p className="text-muted-foreground text-xs">
              Store this as a pipeline secret (e.g. <code className="font-mono">BEACON_API_TOKEN</code>) — see{" "}
              <code className="font-mono">examples/ci-cd</code> for a real GitHub Actions workflow. A CI key can&apos;t
              list apps/channels by slug, so <code className="font-mono">beacon deploy</code> needs{" "}
              <code className="font-mono">--channel-id &lt;uuid&gt;</code> instead.
            </p>
          )}
          <DialogFooter>
            <Button onClick={() => setRevealedKey(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!revokeTarget}
        onOpenChange={(open) => !open && setRevokeTarget(null)}
        title={`Revoke "${revokeTarget?.name}"?`}
        description="Any device or CI job using this key will immediately lose access to the device-facing API."
        confirmLabel="Revoke key"
        destructive
        isLoading={isRevoking}
        onConfirm={confirmRevoke}
      />
    </div>
  );
}
