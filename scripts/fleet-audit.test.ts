// Runs fleet-audit against a fake `gh`, so nothing reaches GitHub.
import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const allowed = ["deathpie", "awepeeps", "sakuragaoka-homelab"];

function run(args: string[] = [], script = "echo '[]'") {
  const dir = mkdtempSync(join(tmpdir(), "fleet-audit-"));
  const log = join(dir, "calls");
  writeFileSync(
    join(dir, "gh"),
    `#!/bin/sh\necho "$*" >> '${log}'\n${script}\n`,
  );
  chmodSync(join(dir, "gh"), 0o755);
  const p = Bun.spawnSync(
    [process.execPath, join(import.meta.dir, "fleet-audit.ts"), ...args],
    {
      env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, GH_CONFIG_DIR: dir },
    },
  );
  const calls = existsSync(log)
    ? readFileSync(log, "utf8").trim().split("\n")
    : [];
  rmSync(dir, { recursive: true });
  return { code: p.exitCode, calls };
}

test("reads only the three allowed owners", () => {
  const { code, calls } = run();
  expect(code).toBe(0);
  expect(calls.map((call) => call.split(" ").slice(0, 3).join(" "))).toEqual(
    allowed.map((owner) => `repo list ${owner}`),
  );
});

test("refuses any other owner before calling gh", () => {
  for (const owner of ["simpsonm09", "simpsonm09-projects"]) {
    const { code, calls } = run(["--owner", owner]);
    expect(code).toBe(2);
    expect(calls).toEqual([]);
  }
});

test("reads a third party fork parent but never a work owner's", () => {
  for (const [parent, read] of [
    ["someone/tool", true],
    ["SimpsonM09/tool", false],
  ] as const) {
    const fake = `case "$*" in
  "repo list deathpie"*) echo '[{"name":"tool","isFork":true}]' ;;
  "api repos/deathpie/tool") echo '{"fork":true,"default_branch":"main","parent":{"full_name":"${parent}"}}' ;;
  *) echo '[]' ;;
esac`;
    const { calls } = run(["--owner", "deathpie"], fake);
    expect(calls.some((call) => call.startsWith(`api repos/${parent}/`))).toBe(
      read,
    );
  }
});
