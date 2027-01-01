#!/usr/bin/env bun
// List what needs a person across the personal account and its organizations.
//
// fleet-audit checks settings and files. This checks the things that go wrong
// on their own: failing checks on main, workflows GitHub refuses to start,
// issues the workflows opened, updates nobody merged, and open security
// alerts. It only reads. Exit 1 means something needs attention.
import { tmpdir } from "node:os";

const owners = ["deathpie", "awepeeps", "sakuragaoka-homelab"];
const STUCK_DAYS = 7;
// Private-repository leads merge only after green Checks from this change on.
const MERGED_CHECK_SINCE = "2026-12-15T00:00:00Z";
const alertLabels = ["checks-failing", "direct-push"];

const daysAgo = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString();

const unread = new Set<string>();

// GitHub limits how many calls one account may have open, so only this many run
// at once; the rest wait their turn.
const MAX_CALLS = 8;
let running = 0;
const waiting: (() => void)[] = [];

async function gh(...args: string[]) {
  if (running >= MAX_CALLS) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    running++;
  }
  try {
    const p = Bun.spawn(["gh", "api", ...args], {
      cwd: tmpdir(),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    return { ok: code === 0, stdout, stderr };
  } finally {
    // Hand the place to the next call, or give it up.
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

// `optional` is for features a private repository on GitHub Free does not have.
// GitHub answers those with 403 or 404; a rate limit or an outage is still unread.
async function api(path: string, optional = false): Promise<any> {
  const { ok, stdout, stderr } = await gh(path);
  if (ok) return JSON.parse(stdout);
  const absent = /HTTP 40[34]\b/.test(stderr) && !/rate limit/i.test(stderr);
  if (!optional || !absent) unread.add(path);
  return null;
}

async function raw(
  repo: string,
  path: string,
  ref: string,
): Promise<string | null> {
  const { ok, stdout } = await gh(
    "-H",
    "Accept: application/vnd.github.raw",
    `repos/${repo}/contents/${path}?ref=${ref}`,
  );
  return ok ? stdout : null;
}

// The exception table is `| Rule | Reason | Revisit |`.
async function hasException(
  repo: string,
  ref: string,
  rule: string,
): Promise<boolean> {
  const body = await raw(repo, "docs/exceptions.md", ref);
  if (body === null) return false;
  for (const line of body.split("\n")) {
    if (!line.trimStart().startsWith("|")) continue;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    const first = cells[0] ?? "";
    if (!first || first.toLowerCase() === "rule") continue;
    if (/^:?-+:?$/.test(first.replace(/\s/g, ""))) continue;
    for (const match of first.matchAll(/\b[A-Z]\d+(?:\.\d+)?\b/g)) {
      if (match[0].toLowerCase() === rule.toLowerCase()) return true;
    }
  }
  return false;
}

async function alertsOff(repo: string): Promise<boolean> {
  const { ok, stderr } = await gh(`repos/${repo}/vulnerability-alerts`);
  return !ok && /HTTP 404\b/.test(stderr);
}

// Private repositories on Free have no required-check ruleset. A lead must wait
// for the pull request's Checks run; this catches merges that did not.
async function mergedWithoutGreenChecks(
  full: string,
  week: string,
): Promise<string[]> {
  const workflows =
    (await api(`repos/${full}/actions/workflows`))?.workflows ?? [];
  const hasChecksWorkflow = workflows.some(
    (workflow: any) =>
      workflow.path?.endsWith("/checks.yml") ||
      workflow.path?.endsWith("/ci.yml"),
  );
  if (!hasChecksWorkflow) return [];
  const since = week > MERGED_CHECK_SINCE ? week : MERGED_CHECK_SINCE;
  const pulls =
    (await api(
      `repos/${full}/pulls?state=closed&sort=updated&direction=desc&per_page=100`,
    )) ?? [];
  const checkPull = async (pull: any): Promise<string[]> => {
    if (!pull.merged_at || pull.merged_at < since) return [];
    const workflowRuns =
      (
        await api(
          `repos/${full}/actions/runs?head_sha=${pull.head.sha}&per_page=100`,
        )
      )?.workflow_runs ?? [];
    const checksRuns = workflowRuns.filter(
      (run: any) =>
        run.event === "pull_request" &&
        (run.path?.endsWith("/checks.yml") || run.path?.endsWith("/ci.yml")),
    );
    const greenBefore = checksRuns.some(
      (run: any) =>
        run.conclusion === "success" &&
        run.updated_at !== null &&
        Date.parse(run.updated_at) <= Date.parse(pull.merged_at),
    );
    if (greenBefore) return [];
    const passedAfter = checksRuns.find(
      (run: any) =>
        run.conclusion === "success" &&
        run.updated_at !== null &&
        Date.parse(run.updated_at) > Date.parse(pull.merged_at),
    );
    const latest = checksRuns[0];
    const why = passedAfter
      ? `Checks passed ${Math.round(
          (Date.parse(passedAfter.updated_at) - Date.parse(pull.merged_at)) /
            1000,
        )}s after merge`
      : !latest
        ? "no Checks run on the head commit"
        : `Checks ${latest.conclusion ?? `were ${latest.status}`} when merged`;
    return [
      `merged without successful Checks: ${pull.title} ${pull.html_url} (${why})`,
    ];
  };
  return (await Promise.all(pulls.map(checkPull))).flat();
}

async function check(repo: any): Promise<string[]> {
  const full = repo.full_name;
  const found: string[] = [];
  const week = daysAgo(STUCK_DAYS);

  for (const label of alertLabels) {
    const issues = await api(`repos/${full}/issues?state=open&labels=${label}`);
    for (const issue of issues ?? []) {
      found.push(`issue: ${issue.title} ${issue.html_url}`);
    }
  }

  // The newest finished run of each workflow file on the default branch.
  const branch = encodeURIComponent(repo.default_branch);
  const runs =
    (await api(`repos/${full}/actions/runs?branch=${branch}&per_page=100`))
      ?.workflow_runs ?? [];
  const seen = new Set<string>();
  for (const run of runs) {
    // "dynamic" runs are GitHub's own, such as a Dependabot update job.
    if (
      run.status !== "completed" ||
      run.path.startsWith("dynamic/") ||
      seen.has(run.path)
    )
      continue;
    seen.add(run.path);
    if (["failure", "timed_out", "startup_failure"].includes(run.conclusion)) {
      found.push(
        `failing on ${repo.default_branch}: ${run.name} ${run.html_url}`,
      );
    }
  }

  // GitHub refused to start these, so no job or pull request shows the reason.
  const refused =
    (
      await api(
        `repos/${full}/actions/runs?status=startup_failure&created=>=${week}&per_page=100`,
      )
    )?.workflow_runs ?? [];
  for (const path of new Set<string>(refused.map((run: any) => run.path))) {
    const last = refused.find((run: any) => run.path === path);
    found.push(`would not start: ${path} ${last.html_url}`);
  }

  if (repo.private) {
    found.push(...(await mergedWithoutGreenChecks(full, week)));
  }

  const open = await api(`repos/${full}/pulls?state=open&per_page=100`);
  for (const pull of open ?? []) {
    if (pull.user.login === "dependabot[bot]" && pull.created_at < week) {
      found.push(
        `update open over ${STUCK_DAYS} days: ${pull.title} ${pull.html_url}`,
      );
    }
  }

  const alertsPath = `repos/${full}/dependabot/alerts?state=open&per_page=100`;
  const packages = await api(alertsPath, true);
  if (packages === null) {
    const known =
      (await hasException(full, repo.default_branch, "C3.1")) &&
      (await alertsOff(full));
    if (!known) unread.add(alertsPath);
  } else if (packages.length > 0) {
    found.push(
      `${packages.length} package alert(s) ${repo.html_url}/security/dependabot`,
    );
  }
  for (const [kind, name] of [
    ["code-scanning", "code"],
    ["secret-scanning", "secret"],
  ]) {
    const alerts =
      (await api(
        `repos/${full}/${kind}/alerts?state=open&per_page=100`,
        true,
      )) ?? [];
    if (alerts.length > 0) {
      found.push(
        `${alerts.length} ${name} alert(s) ${repo.html_url}/security/${kind}`,
      );
    }
  }
  return found;
}

let total = 0;
for (const owner of owners) {
  const path =
    owner === "deathpie"
      ? "user/repos?affiliation=owner"
      : `orgs/${owner}/repos?type=all`;
  const repos = await api(`${path}&per_page=100`);
  if (repos === null) continue;
  const mine = repos.filter(
    (repo: any) => !repo.archived && repo.owner.login === owner,
  );
  const results = await Promise.all(mine.map(check));
  for (const [i, repo] of mine.entries()) {
    const found = results[i];
    total += found.length;
    if (found.length > 0)
      console.log(
        `${repo.full_name}\n${found.map((f: string) => `  ${f}`).join("\n")}`,
      );
  }
}

// A read that failed is not a clean result.
for (const path of [...unread].sort()) console.log(`could not read ${path}`);
if (total === 0 && unread.size === 0) console.log("Nothing needs attention.");
process.exit(total > 0 || unread.size > 0 ? 1 : 0);
