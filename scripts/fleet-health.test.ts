import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "fleet-health-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// A stand-in for `gh`: one public repository, with the given answer to the
// questions that match `asked`. Everything else is empty.
async function run(answer: string, asked = "*/code-scanning/*") {
  const repo = JSON.stringify([
    {
      full_name: "deathpie/one",
      html_url: "https://example.invalid/one",
      owner: { login: "deathpie" },
      default_branch: "main",
      archived: false,
      private: false,
    },
  ]);
  writeFileSync(
    join(dir, "gh"),
    `#!/usr/bin/env bash
case "$2" in
  user/repos*) echo '${repo}' ;;
  ${asked}) ${answer} ;;
  */actions/runs*) echo '{"workflow_runs":[]}' ;;
  *) echo '[]' ;;
esac
`,
  );
  chmodSync(join(dir, "gh"), 0o755);
  const p = Bun.spawn(
    [process.execPath, join(import.meta.dir, "fleet-health.ts")],
    {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
      stdout: "pipe",
    },
  );
  return { out: await new Response(p.stdout).text(), code: await p.exited };
}

test("a feature the repository does not have is not a problem", async () => {
  const { out, code } = await run(
    `echo 'gh: Code scanning is not enabled (HTTP 403)' >&2; exit 1`,
  );
  expect(out).toBe("Nothing needs attention.\n");
  expect(code).toBe(0);
});

for (const error of [
  "gh: You have exceeded a secondary rate limit (HTTP 403)",
  "gh: Bad gateway (HTTP 502)",
]) {
  test(`a refused question is reported: ${error}`, async () => {
    const { out, code } = await run(`echo '${error}' >&2; exit 1`);
    expect(out).toContain("could not read repos/deathpie/one/code-scanning/");
    expect(code).toBe(1);
  });
}

test("questions that failed are listed in a fixed order", async () => {
  // The first of the two asked answers last.
  const { out } = await run(
    `[[ "$2" == *page=100 ]] && sleep 0.3; echo 'gh: Bad gateway (HTTP 502)' >&2; exit 1`,
    "*/issues*|*/code-scanning/*",
  );
  const lines = out.trim().split("\n");
  expect(lines).toHaveLength(3);
  expect(lines).toEqual([...lines].sort());
});
