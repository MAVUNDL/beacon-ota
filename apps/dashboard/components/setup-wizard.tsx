"use client";

import * as React from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { CheckCircle2, Loader2, RadioTower, XCircle } from "lucide-react";

import { api, ApiError } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/**
 * Shown instead of the whole dashboard when this Beacon instance has no Bundling DB connected yet
 * — a genuinely fresh install, or one whose connection stopped working. There's no org/app data to
 * show either way, so this isn't a page inside the app shell, it *replaces* it (see
 * `providers.tsx`'s `SetupGate`, which decides whether to render this or `children`).
 *
 * This is the same "pick a driver, paste a connection string, test it" form as the Database
 * settings page's "Connect a database" card, but test-and-activate in one step instead of
 * test-then-save — nothing is using this database yet, so there's no reason to make an operator
 * save first and activate separately the way there is for an already-running instance. See
 * `packages/db/src/bundlingClient.ts`'s `activateDatabase()` for the real mechanism (test,
 * migrate, swap — no restart).
 */
const ConnectSchema = z.object({
  driver: z.enum(["postgres", "mysql", "sqlite"]),
  connectionString: z.string().min(1, "Required"),
});

type TestResult = { ok: true; message: string } | { ok: false; reason: string } | null;

export function SetupWizard({ onConfigured }: { onConfigured: () => void }) {
  const [testResult, setTestResult] = React.useState<TestResult>(null);
  const [isTesting, setIsTesting] = React.useState(false);
  const [isConnecting, setIsConnecting] = React.useState(false);
  const [connectError, setConnectError] = React.useState<string | null>(null);

  const form = useForm<z.infer<typeof ConnectSchema>>({
    resolver: zodResolver(ConnectSchema),
    defaultValues: { driver: "postgres", connectionString: "" },
  });
  const driver = form.watch("driver");

  async function testConnection() {
    const values = form.getValues();
    if (!values.connectionString) {
      form.setError("connectionString", { message: "Required" });
      return;
    }
    setIsTesting(true);
    setTestResult(null);
    try {
      setTestResult(await api.credentials.database.test(values));
    } catch (err) {
      setTestResult({ ok: false, reason: err instanceof ApiError ? err.message : "Could not reach the server" });
    } finally {
      setIsTesting(false);
    }
  }

  async function onSubmit(values: z.infer<typeof ConnectSchema>) {
    setIsConnecting(true);
    setConnectError(null);
    try {
      await api.setup.connect(values);
      onConfigured();
    } catch (err) {
      setConnectError(err instanceof ApiError ? err.message : "Could not connect this database");
    } finally {
      setIsConnecting(false);
    }
  }

  return (
    <div className="flex min-h-svh items-center justify-center p-6">
      <Card className="w-full max-w-lg animate-in fade-in slide-in-from-bottom-2 duration-300">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-xl">
            <RadioTower className="size-5" />
            Welcome to Beacon
          </CardTitle>
          <CardDescription>
            Connect a database for your release data before you can start shipping OTA updates. Test it, then
            connect — this migrates it and makes it active immediately, no restart needed.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="grid gap-4">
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
                              : "./.beacon-sqlite/bundling.db"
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
              {connectError && <p className="text-destructive text-sm">{connectError}</p>}

              <div className="flex gap-2">
                <Button type="button" variant="outline" disabled={isTesting} onClick={testConnection}>
                  {isTesting && <Loader2 className="animate-spin" />}
                  Test connection
                </Button>
                <Button type="submit" disabled={isConnecting || !testResult?.ok}>
                  {isConnecting && <Loader2 className="animate-spin" />}
                  Connect & activate
                </Button>
              </div>
              {!testResult?.ok && <p className="text-muted-foreground text-xs">Test the connection successfully before connecting it.</p>}
            </form>
          </Form>
        </CardContent>
      </Card>
    </div>
  );
}
