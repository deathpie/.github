// Runs core-drift against a fake `gh`, so nothing reaches GitHub.
import { expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("reads only the three allowed owners", () => {
  const dir = mkdtempSync(join(tmpdir(), "core-drift-"));
  const log = join(dir, "calls");
  writeFileSync(join(dir, "gh"), `#!/bin/sh\necho "$*" >> '${log}'\n`);
  chmodSync(join(dir, "gh"), 0o755);
  Bun.spawnSync([process.execPath, join(import.meta.dir, "core-drift.ts")], {
    cwd: join(import.meta.dir, ".."),
    env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, GH_CONFIG_DIR: dir },
  });
  const read = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((call) => /repos\/([^/]+)\/\.github\/contents\//.exec(call)?.[1]);
  rmSync(dir, { recursive: true });
  const allowed = ["deathpie", "awepeeps", "sakuragaoka-homelab"];
  expect(read).toEqual([...allowed, ...allowed]);
});
