"use client";

import * as React from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { CheckCircle2, Database as DatabaseIcon, Loader2, Plug, Trash2, XCircle } from "lucide-react";
import { toast } from "sonner";

import { api, ApiError } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { useBreadcrumbs } from "@/lib/breadcrumb-context";
import { formatDateTime } from "@/lib/utils";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const DRIVER_LABEL: Record<string, string> = { postgres: "PostgreSQL", mysql: "MySQL", sqlite: "SQLite" };

const ConnectSchema = z.object({
  name: z.string().min(1, "Give this connection a name"),
  driver: z.enum(["postgres", "mysql", "sqlite"]),
  connectionString: z.string().min(1, "Required"),
});

type TestResult = { ok: true; message: string } | { ok: false; reason: string } | null;

/**
 * "Connect Database" tests and saves a **Bundling DB** candidate into the encrypted credential
 * vault — real, live, working. This is deliberately never about the System DB (auth, orgs — this
 * server's own control plane): that stays a fixed, boot-time deployment detail, because nothing
 * about it needs to change while the server runs. Saving a tested connection here means it's
 * ready and encrypted at rest; hitting "Activate" on it (in the list below) is what actually tests
 * it again, migrates it, and swaps the server's live connection over — no restart needed, see
 * `packages/db/src/bundlingClient.ts`'s doc comment for why that's safe here in a way it isn't for
 * the System DB.
 */
function ConnectDatabaseForm({ onSaved }: { onSaved: () => void }) {
  const [testResult, setTestResult] = React.useState<TestResult>(null);
  const [isTesting, setIsTesting] = React.useState(false);
  const [isSaving, setIsSaving] = React.useState(false);

  const form = useForm<z.infer<typeof ConnectSchema>>({
    resolver: zodResolver(ConnectSchema),
    defaultValues: { name: "", driver: "postgres", connectionString: "" },
  });

  async function testConnection() {
    const values = form.getValues();
    if (!values.connectionString) {
      form.setError("connectionString", { message: "Required" });
      return;
    }
    setIsTesting(true);
    setTestResult(null);
    try {
      const result = await api.credentials.database.test({ driver: values.driver, connectionString: values.connectionString });
      setTestResult(result);
    } catch (err) {
      setTestResult({ ok: false, reason: err instanceof ApiError ? err.message : "Could not reach the server" });
    } finally {
      setIsTesting(false);
    }
  }

  async function onSubmit(values: z.infer<typeof ConnectSchema>) {
    setIsSaving(true);
    try {
      await api.credentials.database.create(values);
      toast.success(`"${values.name}" saved — encrypted at rest`);
      form.reset({ name: "", driver: values.driver, connectionString: "" });
      setTestResult(null);
      onSaved();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not save connection");
    } finally {
      setIsSaving(false);
    }
  }

  const driver = form.watch("driver");

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Plug className="text-muted-foreground size-4" />
          Connect a database
        </CardTitle>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="grid gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Name</FormLabel>
                    <FormControl>
                      <Input placeholder="Production Postgres" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="driver"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Driver</FormLabel>
                    <Select
                      value={field.value}
                      onValueChange={(v) => {
                        field.onChange(v);
                        setTestResult(null);
                      }}
                    >
                      <FormControl>
                        <SelectTrigger className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="postgres">PostgreSQL</SelectItem>
                        <SelectItem value="mysql">MySQL</SelectItem>
                        <SelectItem value="sqlite">SQLite</SelectItem>
                      </SelectContent>
                    </Select>
                  </FormItem>
                )}
              />
            </div>
            <FormField
              control={form.control}
              name="connectionString"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{driver === "sqlite" ? "File path" : "Connection string"}</FormLabel>
                  <FormControl>
                    <Input
                      className="font-mono text-sm"
                      placeholder={
                        driver === "postgres"
                          ? "postgres://user:pass@host:5432/dbname"
                          : driver === "mysql"
                            ? "mysql://user:pass@host:3306/dbname"
                            : "./.beacon-sqlite/beacon.db"
                      }
                      {...field}
                      onChange={(e) => {
                        field.onChange(e);
                        setTestResult(null);
                      }}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {testResult && (
              <div
                className={`flex items-start gap-2 rounded-md border p-3 text-sm ${
                  testResult.ok ? "border-success/30 bg-success/10 text-success" : "border-destructive/30 bg-destructive/10 text-destructive"
                }`}
              >
                {testResult.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" /> : <XCircle className="mt-0.5 size-4 shrink-0" />}
                <span>{testResult.ok ? testResult.message : `Could not connect: ${testResult.reason}`}</span>
              </div>
            )}

            <div className="flex gap-2">
              <Button type="button" variant="outline" disabled={isTesting} onClick={testConnection}>
                {isTesting && <Loader2 className="animate-spin" />}
                Test connection
              </Button>
              <Button type="submit" disabled={isSaving || !testResult?.ok}>
                {isSaving && <Loader2 className="animate-spin" />}
                Save connection
              </Button>
            </div>
            {!testResult?.ok && (
              <p className="text-muted-foreground text-xs">Test the connection successfully before saving it.</p>
            )}
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}

function SavedConnections({ onActivated }: { onActivated: () => void }) {
  const { data, isLoading, refetch } = useApiQuery(() => api.credentials.database.list(), []);
  const [removeTarget, setRemoveTarget] = React.useState<{ id: string; name: string } | null>(null);
  const [isRemoving, setIsRemoving] = React.useState(false);
  const [activateTarget, setActivateTarget] = React.useState<{ id: string; name: string } | null>(null);
  const [isActivating, setIsActivating] = React.useState(false);

  async function confirmRemove() {
    if (!removeTarget) return;
    setIsRemoving(true);
    try {
      await api.credentials.database.remove(removeTarget.id);
      toast.success(`"${removeTarget.name}" removed`);
      setRemoveTarget(null);
      refetch();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not remove connection");
    } finally {
      setIsRemoving(false);
    }
  }

  async function confirmActivate() {
    if (!activateTarget) return;
    setIsActivating(true);
    try {
      await api.credentials.database.activate(activateTarget.id);
      toast.success(`"${activateTarget.name}" is now the active Bundling DB — migrated and live, no restart needed`);
      setActivateTarget(null);
      onActivated();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not activate this connection");
    } finally {
      setIsActivating(false);
    }
  }

  const saved = data?.credentials ?? [];

  return (
    <Card className="py-0">
      <CardContent className="px-0">
        {isLoading ? (
          <Skeleton className="m-4 h-24" />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Driver</TableHead>
                <TableHead>Saved by</TableHead>
                <TableHead>Saved</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {saved.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="text-muted-foreground h-24 text-center">
                    No saved connections yet — tested connections you save appear here, encrypted at rest.
                  </TableCell>
                </TableRow>
              )}
              {saved.map((cred) => (
                <TableRow key={cred.id}>
                  <TableCell className="font-medium">{cred.name}</TableCell>
                  <TableCell>
                    <Badge variant="outline">{DRIVER_LABEL[cred.driver] ?? cred.driver}</Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground text-sm">{cred.createdByName ?? "—"}</TableCell>
                  <TableCell className="text-muted-foreground text-sm">{formatDateTime(cred.createdAt)}</TableCell>
                  <TableCell className="flex justify-end gap-1 text-right">
                    <Button variant="outline" size="sm" onClick={() => setActivateTarget({ id: cred.id, name: cred.name })}>
                      Activate
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setRemoveTarget({ id: cred.id, name: cred.name })}>
                      <Trash2 /> Remove
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <ConfirmDialog
        open={!!removeTarget}
        onOpenChange={(open) => !open && setRemoveTarget(null)}
        title={`Remove "${removeTarget?.name}"?`}
        description="This only deletes the saved credential — it has no effect on the server's currently active database connection."
        confirmLabel="Remove"
        destructive
        isLoading={isRemoving}
        onConfirm={confirmRemove}
      />

      <ConfirmDialog
        open={!!activateTarget}
        onOpenChange={(open) => !open && setActivateTarget(null)}
        title={`Activate "${activateTarget?.name}"?`}
        description="Tests it again, runs any pending migrations, and swaps the server's live Bundling DB connection to it immediately — no restart. Existing apps/releases/devices will come from this database from now on."
        confirmLabel="Activate"
        isLoading={isActivating}
        onConfirm={confirmActivate}
      />
    </Card>
  );
}

function SchemaBrowser() {
  const { data, isLoading } = useApiQuery(() => api.system.schema(), []);
  const [openTable, setOpenTable] = React.useState<string | null>(null);
  const tables = data?.tables ?? [];

  if (isLoading) return <Skeleton className="h-64" />;

  return (
    <div className="grid gap-2">
      <p className="text-muted-foreground text-sm">
        {tables.length} tables, read live from the database's own catalog — not generated from source.
      </p>
      {tables.map((table) => (
        <Card key={table.name} className="py-0">
          <button
            type="button"
            onClick={() => setOpenTable(openTable === table.name ? null : table.name)}
            className="hover:bg-muted/50 flex w-full items-center justify-between px-4 py-2.5 text-left text-sm font-medium"
          >
            <span className="font-mono">{table.name}</span>
            <span className="text-muted-foreground font-normal">{table.columns.length} columns</span>
          </button>
          {openTable === table.name && (
            <div className="border-t px-4 py-3">
              <table className="w-full text-xs">
                <tbody>
                  {table.columns.map((col) => (
                    <tr key={col.name} className="border-b last:border-0">
                      <td className="text-foreground py-1.5 pr-4 font-mono">{col.name}</td>
                      <td className="text-muted-foreground py-1.5 pr-4 font-mono">{col.type}</td>
                      <td className="text-muted-foreground py-1.5">{col.nullable ? "nullable" : "not null"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ))}
    </div>
  );
}

function MigrationsHistory() {
  const { data, isLoading } = useApiQuery(() => api.system.migrations(), []);
  const migrations = data?.migrations ?? [];

  if (isLoading) return <Skeleton className="h-48" />;

  return (
    <Card className="py-0">
      <CardContent className="px-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Applied</TableHead>
              <TableHead>Hash</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {migrations.length === 0 && (
              <TableRow>
                <TableCell colSpan={2} className="text-muted-foreground h-24 text-center">
                  No migrations recorded yet.
                </TableCell>
              </TableRow>
            )}
            {migrations.map((m) => (
              <TableRow key={m.hash}>
                <TableCell className="text-sm">{m.createdAt ? formatDateTime(m.createdAt) : "—"}</TableCell>
                <TableCell className="text-muted-foreground font-mono text-xs">{m.hash.slice(0, 16)}…</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

export default function DatabaseSettingsPage() {
  useBreadcrumbs([{ label: "Settings" }, { label: "Database" }]);

  const { data: health, isLoading: healthLoading } = useApiQuery(() => api.system.health(), []);
  const [connectionsKey, setConnectionsKey] = React.useState(0);
  // Bumped on activation too, so the Schema/Migrations tabs re-fetch against whichever Bundling DB
  // just became active instead of showing a stale snapshot of the one before it.
  const [bundlingEpoch, setBundlingEpoch] = React.useState(0);
  const refreshAfterActivate = React.useCallback(() => setBundlingEpoch((e) => e + 1), []);

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Database</h1>
        <p className="text-muted-foreground text-sm">
          Connect and test databases, browse the live schema, and see applied migrations.
        </p>
      </div>

      {healthLoading ? (
        <Skeleton className="h-16" />
      ) : health ? (
        <Card>
          <CardContent className="grid gap-2 py-4">
            <div className="flex flex-wrap items-center gap-3">
              <DatabaseIcon className="text-muted-foreground size-4" />
              <span className="text-sm">System DB (auth, orgs — fixed at deploy time)</span>
              <Badge variant="outline">{DRIVER_LABEL[health.dbDriver] ?? health.dbDriver}</Badge>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <DatabaseIcon className="text-muted-foreground size-4" />
              <span className="text-sm">Bundling DB (apps, releases — connect below)</span>
              <Badge variant={health.bundlingConfigured ? "success" : "destructive"}>
                {health.bundlingConfigured ? (DRIVER_LABEL[health.bundlingDriver] ?? health.bundlingDriver) : "Not connected"}
              </Badge>
            </div>
          </CardContent>
        </Card>
      ) : null}

      <Tabs defaultValue="connections">
        <TabsList>
          <TabsTrigger value="connections">Connections</TabsTrigger>
          <TabsTrigger value="schema">Schema</TabsTrigger>
          <TabsTrigger value="migrations">Migrations</TabsTrigger>
        </TabsList>

        <TabsContent value="connections" className="grid gap-6">
          <ConnectDatabaseForm onSaved={() => setConnectionsKey((k) => k + 1)} />
          <div key={connectionsKey}>
            <h2 className="mb-2 text-sm font-medium">Saved connections</h2>
            <SavedConnections onActivated={refreshAfterActivate} />
          </div>
          <Card>
            <CardContent className="text-muted-foreground grid gap-2 py-4 text-sm">
              <p>
                Every connection here is a candidate <span className="text-foreground font-medium">Bundling DB</span> — where
                apps, releases, and device data live. Saving one tests it and stores it{" "}
                <span className="text-foreground font-medium">encrypted at rest</span>; hitting{" "}
                <span className="text-foreground font-medium">Activate</span> tests it again, runs any pending migrations, and
                swaps the server&apos;s live connection to it — immediately, no restart.
              </p>
              <p>
                The <span className="text-foreground font-medium">System DB</span> above (auth, orgs, this vault itself) is
                different: it&apos;s a fixed, boot-time deployment detail (
                <code className="font-mono text-xs">BEACON_DB_DRIVER</code>/<code className="font-mono text-xs">DATABASE_URL</code>),
                the same as it&apos;s always been — nothing about it needs to change while the server runs, so there&apos;s no
                Activate button for it.
              </p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="schema" key={`schema-${bundlingEpoch}`}>
          <SchemaBrowser />
        </TabsContent>

        <TabsContent value="migrations" key={`migrations-${bundlingEpoch}`}>
          <MigrationsHistory />
        </TabsContent>
      </Tabs>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Supported databases</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm">
          <p className="text-muted-foreground">
            Beacon runs identically on any of the three — same schema, same features, same test suite passing against
            all three real databases.
          </p>
          <ul className="text-muted-foreground grid list-disc gap-1 pl-5">
            <li>
              <span className="text-foreground font-medium">PostgreSQL</span> — the default. Any Postgres-wire-compatible
              host works (Neon, Supabase, RDS, CockroachDB, your own).
            </li>
            <li>
              <span className="text-foreground font-medium">MySQL</span> — MySQL 8+, MariaDB, PlanetScale, Aurora MySQL,
              or any MySQL-wire-compatible host.
            </li>
            <li>
              <span className="text-foreground font-medium">SQLite</span> — a single file, zero external infrastructure.
              The right choice for a small self-hosted instance with no database of its own.
            </li>
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
