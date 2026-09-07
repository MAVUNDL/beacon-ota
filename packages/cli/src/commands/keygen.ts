import { Command } from "commander";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import pc from "picocolors";
import { generateSigningKeyPair } from "@beacon/core";

interface KeygenOpts {
  out: string;
}

export function registerKeygenCommand(program: Command): void {
  program
    .command("keygen")
    .description(
      "Generate a standalone Ed25519 signing keypair (PEM) for local inspection or backup.\n\n" +
        "NOTE: you do NOT need this for normal use — `beacon apps create` already generates and stores " +
        "a signing keypair server-side for every app, and its private key never leaves the server. This " +
        "command is a separate, offline utility; the keypair it writes is not wired into any app.",
    )
    .option("--out <dir>", "Directory to write signing-key.pub.pem / signing-key.pem into", ".")
    .action((opts: KeygenOpts) => {
      const { publicKey, privateKey } = generateSigningKeyPair();
      const pubPath = join(opts.out, "signing-key.pub.pem");
      const privPath = join(opts.out, "signing-key.pem");

      writeFileSync(pubPath, publicKey, { mode: 0o644 });
      writeFileSync(privPath, privateKey, { mode: 0o600 });

      console.log(pc.green(`✔ Wrote ${pubPath} and ${privPath}`));
      console.log(
        pc.yellow(
          "Reminder: this keypair is standalone — Beacon apps get their own server-managed signing " +
            "key at `apps create` time, and that private key is never exposed via the API.",
        ),
      );
    });
}
