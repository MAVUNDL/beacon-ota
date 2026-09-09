import { Command, Option } from "commander";
import pc from "picocolors";
import { buildClient, fail } from "../context.js";
import { printKeyValue, printTable } from "../format.js";

type DbDriver = "postgres" | "mysql" | "sqlite";

interface DatabaseCredential {
  id: string;
  name: string;
  driver: DbDriver;
  createdByName: string | null;
  createdAt: string;
}

type TestResult = { ok: true; message: string } | { ok: false; reason: string };

/**
 * `beacon db` — the CLI half of the encrypted credential vault also exposed on the dashboard's
 * "Database" settings page (`apps/dashboard/app/(dashboard)/settings/database/page.tsx`). Both
 * call the exact same `/credentials/database*` routes, so a connection tested/saved from one shows
 * up identically in the other. Every saved connection here is a candidate **Bundling DB** (apps,
 * releases, devices) — see `packages/db/src/bundlingClient.ts`'s doc comment. `beacon db connect`
 * only saves it, encrypted; `beacon db activate` is the one command that actually tests it again,
 * migrates it, and swaps the server's live connection over — no restart. The System DB (auth,
 * orgs — this server's own control plane) is different: it's a fixed, boot-time deployment detail
 * (`BEACON_DB_DRIVER`/`DATABASE_URL`), the same as it's always been, with no CLI command to switch
 * it, because nothing about it needs to change while the server is running.
 */
export function registerDatabaseCommands(program: Command): void {
  const db = program.command("db").description("Connect, test, and manage saved database credentials");

  db.command("test")
    .description("Test a connection string live, without saving it (POST /credentials/database/test)")
    .addOption(new Option("--driver <driver>", "Database dialect").choices(["postgres", "mysql", "sqlite"]).makeOptionMandatory())
    .requiredOption("--connection-string <value>", "Connection string (or file path, for sqlite)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { driver: DbDriver; connectionString: string; apiUrl?: string }) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl });
      const result = await client.post<TestResult>("/credentials/database/test", {
        driver: opts.driver,
        connectionString: opts.connectionString,
      });
      if (result.ok) {
        console.log(pc.green(`✔ ${result.message}`));
      } else {
        fail(`Could not connect: ${result.reason}`);
      }
    });

  db.command("connect")
    .description(
      "Test a connection string, then save it to the encrypted credential vault (POST /credentials/database/test, then POST /credentials/database)",
    )
    .requiredOption("--name <name>", "Name for this saved connection")
    .addOption(new Option("--driver <driver>", "Database dialect").choices(["postgres", "mysql", "sqlite"]).makeOptionMandatory())
    .requiredOption("--connection-string <value>", "Connection string (or file path, for sqlite)")
    .option("--skip-test", "Save without testing first (not recommended)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { name: string; driver: DbDriver; connectionString: string; skipTest?: boolean; apiUrl?: string }) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl });

      if (!opts.skipTest) {
        const result = await client.post<TestResult>("/credentials/database/test", {
          driver: opts.driver,
          connectionString: opts.connectionString,
        });
        if (!result.ok) {
          fail(`Could not connect, not saving: ${result.reason} (pass --skip-test to save anyway)`);
        }
        console.log(pc.green(`✔ ${(result as { ok: true; message: string }).message}`));
      }

      const { credential } = await client.post<{ credential: DatabaseCredential }>("/credentials/database", {
        name: opts.name,
        driver: opts.driver,
        connectionString: opts.connectionString,
      });
      console.log(pc.green(`✔ Saved "${credential.name}" — encrypted at rest`));
      printKeyValue({ id: credential.id, driver: credential.driver, createdAt: new Date(credential.createdAt).toLocaleString() });
      console.log(pc.dim(`  Saved, not active yet — run \`beacon db activate --id ${credential.id}\` to make it the live Bundling DB.`));
    });

  db.command("list")
    .description("List saved database credentials (GET /credentials/database) — never shows the connection string itself")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { apiUrl?: string }) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl });
      const { credentials } = await client.get<{ credentials: DatabaseCredential[] }>("/credentials/database");
      if (credentials.length === 0) {
        console.log(pc.dim("No saved connections yet. Add one with `beacon db connect`."));
        return;
      }
      printTable(
        ["ID", "NAME", "DRIVER", "SAVED BY", "SAVED"],
        credentials.map((c) => [c.id, c.name, c.driver, c.createdByName ?? pc.dim("—"), new Date(c.createdAt).toLocaleString()]),
      );
    });

  db.command("remove")
    .description("Delete a saved database credential (DELETE /credentials/database/:id)")
    .requiredOption("--id <id>", "Credential id (see `beacon db list`)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { id: string; apiUrl?: string }) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl });
      await client.delete(`/credentials/database/${opts.id}`);
      console.log(pc.green("✔ Removed"));
    });

  db.command("activate")
    .description(
      "Make a saved credential the server's live Bundling DB connection: tests it again, runs pending migrations, " +
        "and swaps the connection over immediately — no restart (POST /credentials/database/:id/activate)",
    )
    .requiredOption("--id <id>", "Credential id (see `beacon db list`)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { id: string; apiUrl?: string }) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl });
      await client.post(`/credentials/database/${opts.id}/activate`);
      console.log(pc.green("✔ Activated — this connection is now the live Bundling DB"));
    });

  db.command("schema")
    .description("Show the live database's actual tables and columns (GET /system/schema)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { apiUrl?: string }) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl });
      const { tables } = await client.get<{ tables: { name: string; columns: { name: string; type: string; nullable: boolean }[] }[] }>(
        "/system/schema",
      );
      for (const table of tables) {
        console.log(pc.bold(table.name));
        printTable(
          ["COLUMN", "TYPE", "NULLABLE"],
          table.columns.map((c) => [c.name, c.type, c.nullable ? "yes" : "no"]),
        );
        console.log("");
      }
    });

  db.command("migrations")
    .description("Show applied migration history (GET /system/migrations)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { apiUrl?: string }) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl });
      const { migrations } = await client.get<{ migrations: { hash: string; createdAt: string | null }[] }>("/system/migrations");
      if (migrations.length === 0) {
        console.log(pc.dim("No migrations recorded yet."));
        return;
      }
      printTable(
        ["APPLIED", "HASH"],
        migrations.map((m) => [m.createdAt ? new Date(m.createdAt).toLocaleString() : pc.dim("—"), m.hash]),
      );
    });
}
