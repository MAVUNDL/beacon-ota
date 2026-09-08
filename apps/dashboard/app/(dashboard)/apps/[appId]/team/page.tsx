"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Loader2, Plus, UserMinus, Users } from "lucide-react";
import { toast } from "sonner";

import { api, ApiError, type AppMember } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { useBreadcrumbs } from "@/lib/breadcrumb-context";
import { formatDateTime, initials } from "@/lib/utils";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const ROLE_VARIANT = { owner: "default", admin: "secondary", member: "outline" } as const;

const AddMemberSchema = z.object({
  userId: z.string().uuid("Choose a team member"),
  role: z.enum(["owner", "admin", "member"]),
});

/**
 * Grants an *existing* org member access to this specific app. Deliberately not a "create
 * account" flow like `/settings/team`'s invite dialog — that's what `orgs.addMember` is for.
 * This only narrows/grants access for someone who's already in the org (see `appMembers`'s
 * comment in packages/db/src/schema.ts).
 */
function AddAppMemberDialog({
  appId,
  candidates,
  onAdded,
}: {
  appId: string;
  candidates: { id: string; name: string; email: string }[];
  onAdded: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  const form = useForm<z.infer<typeof AddMemberSchema>>({
    resolver: zodResolver(AddMemberSchema),
    defaultValues: { userId: "", role: "member" },
  });

  React.useEffect(() => {
    if (open) form.reset({ userId: candidates[0]?.id ?? "", role: "member" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function onSubmit(values: z.infer<typeof AddMemberSchema>) {
    setIsSubmitting(true);
    try {
      const { member } = await api.apps.members.add(appId, values);
      toast.success(`${member.name} added as ${member.role}`);
      setOpen(false);
      onAdded();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not add member");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button disabled={candidates.length === 0}>
          <Plus /> Add member
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a member to this app</DialogTitle>
          <DialogDescription>
            Grants an existing organization member access to this app specifically, without
            changing their org-wide role. To invite someone who isn&apos;t in the org yet, use{" "}
            <span className="font-medium">Settings → Team</span> first.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="grid gap-4">
            <FormField
              control={form.control}
              name="userId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Team member</FormLabel>
                  <Select onValueChange={field.onChange} defaultValue={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Choose a team member" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {candidates.map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {c.name} ({c.email})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="role"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Role on this app</FormLabel>
                  <Select onValueChange={field.onChange} defaultValue={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="member">Member</SelectItem>
                      <SelectItem value="admin">Admin</SelectItem>
                      <SelectItem value="owner">Owner</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter className="mt-2">
              <Button type="submit" disabled={isSubmitting || candidates.length === 0}>
                {isSubmitting && <Loader2 className="animate-spin" />}
                Add member
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

export default function AppTeamPage() {
  const { appId } = useParams<{ appId: string }>();
  const [removeTarget, setRemoveTarget] = React.useState<AppMember | null>(null);
  const [isRemoving, setIsRemoving] = React.useState(false);

  const { data: appData } = useApiQuery(() => api.apps.get(appId), [appId]);
  const { data: orgData } = useApiQuery(() => api.orgs.me(), []);
  const { data: membersData, isLoading, refetch } = useApiQuery(() => api.apps.members.list(appId), [appId]);

  const app = appData?.app;
  const members = membersData?.members ?? [];
  const orgMembers = orgData?.members ?? [];
  const candidates = orgMembers.filter((m) => !members.some((am) => am.userId === m.id));

  useBreadcrumbs([{ label: "Dashboard", href: "/" }, { label: app?.name ?? "…", href: app ? `/apps/${app.id}` : undefined }, { label: "Team" }]);

  async function confirmRemove() {
    if (!removeTarget) return;
    setIsRemoving(true);
    try {
      await api.apps.members.remove(appId, removeTarget.userId);
      toast.success(`${removeTarget.name} removed from this app`);
      setRemoveTarget(null);
      refetch();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not remove member");
    } finally {
      setIsRemoving(false);
    }
  }

  return (
    <div className="grid gap-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Team</h1>
          <p className="text-muted-foreground text-sm">
            Collaborators on {app?.name ?? "this app"}, additive to their org-wide role.
          </p>
        </div>
        <AddAppMemberDialog appId={appId} candidates={candidates} onAdded={refetch} />
      </div>

      {isLoading && <Skeleton className="h-72" />}

      {!isLoading && (
        <Card className="py-0">
          <CardHeader className="hidden">
            <CardTitle>Members</CardTitle>
            <CardDescription>Everyone with access to this app specifically.</CardDescription>
          </CardHeader>
          <CardContent className="px-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Member</TableHead>
                  <TableHead>Role on this app</TableHead>
                  <TableHead>Added</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={4} className="text-muted-foreground h-32 text-center">
                      <div className="flex flex-col items-center gap-2">
                        <Users className="size-6 opacity-50" />
                        No app-specific members yet — everyone in the org can still see this app
                        per their org-wide role.
                      </div>
                    </TableCell>
                  </TableRow>
                )}
                {members.map((member) => (
                  <TableRow key={member.id}>
                    <TableCell>
                      <div className="flex items-center gap-2.5">
                        <Avatar className="size-7">
                          <AvatarFallback>{initials(member.name)}</AvatarFallback>
                        </Avatar>
                        <div>
                          <p className="text-sm font-medium">{member.name}</p>
                          <p className="text-muted-foreground text-xs">{member.email}</p>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={ROLE_VARIANT[member.role]} className="capitalize">
                        {member.role}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground text-sm">{formatDateTime(member.createdAt)}</TableCell>
                    <TableCell className="text-right">
                      <Button variant="ghost" size="sm" onClick={() => setRemoveTarget(member)}>
                        <UserMinus /> Remove
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <ConfirmDialog
        open={!!removeTarget}
        onOpenChange={(open) => !open && setRemoveTarget(null)}
        title={`Remove ${removeTarget?.name} from this app?`}
        description="They'll keep whatever access their org-wide role already grants — this only revokes the extra access this app specifically granted them."
        confirmLabel="Remove"
        destructive
        isLoading={isRemoving}
        onConfirm={confirmRemove}
      />
    </div>
  );
}
