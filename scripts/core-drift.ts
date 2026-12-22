#!/usr/bin/env bun
// Compares standards/core.md and hooks/core.yml across the three personal owners' .github
// repositories. Runs locally only: it needs gh logged in.
// The work-side copies are deliberately not checked: work owners are not read
// unless the homelab owner names one. A one-time look is theirs to ask for.
// gh runs from the temp directory so the per-owner gh wrapper picks the token
// from the target owner instead of refusing a cross-account call.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";

// Allow list. Do not add a work owner.
const owners = ["deathpie", "awepeeps", "sakuragaoka-homelab"];

const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

function run(cmd: string[]): string {
  const p = Bun.spawnSync(cmd, { cwd: tmpdir(), stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stderr.toString().trim()}`);
  return p.stdout.toString();
}

const files = ["standards/core.md", "hooks/core.yml"];
let drift = false;
for (const file of files) {
  const local = sha(readFileSync(file, "utf8"));
  console.log(file);
  for (const owner of owners) {
    let hash: string;
    try {
      const body = run(["gh", "api", "-H", "Accept: application/vnd.github.raw", `repos/${owner}/.github/contents/${file}`]);
      hash = sha(body);
    } catch (error) {
      hash = `unreadable (${(error as Error).message.split("\n")[0]})`;
    }
    const same = hash === local;
    if (!same) drift = true;
    console.log(`  ${same ? "ok   " : "DRIFT"} ${owner.padEnd(22)} ${hash}`);
  }
  console.log(`  local                        ${local}`);
}
process.exit(drift ? 1 : 0);
