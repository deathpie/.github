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
const alertLabels = ["checks-failing", "direct-push"];

const daysAgo = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString();

const unread: string[] = [];

// `optional` is for features a private repository on GitHub Free does not have.
function api(path: string, optional = false): any {
  const p = Bun.spawnSync(["gh", "api", path], {
    cwd: tmpdir(),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (p.exitCode === 0) return JSON.parse(p.stdout.toString());
  if (!optional) unread.push(path);
  return null;
}

function raw(repo: string, path: string, ref: string): string | null {
  const p = Bun.spawnSync(
    [
      "gh",
      "api",
      "-H",
      "Accept: application/vnd.github.raw",
      `repos/${repo}/contents/${path}?ref=${ref}`,
    ],
    { cwd: tmpdir(), stdout: "pipe", stderr: "pipe" },
  );
  return p.exitCode === 0 ? p.stdout.toString() : null;
}

// The exception table is `| Rule | Reason | Revisit |`.
function hasException(repo: string, ref: string, rule: string): boolean {
  const body = raw(repo, "docs/exceptions.md", ref);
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

function alertsOff(repo: string): boolean {
  const p = Bun.spawnSync(["gh", "api", `repos/${repo}/vulnerability-alerts`], {
    cwd: tmpdir(),
    stdout: "pipe",
    stderr: "pipe",
  });
  return p.exitCode !== 0 && /HTTP 404\b/.test(p.stderr.toString());
}

function check(repo: any): string[] {
  const full = repo.full_name;
  const found: string[] = [];
  const week = daysAgo(STUCK_DAYS);

  for (const label of alertLabels) {
    for (const issue of api(
      `repos/${full}/issues?state=open&labels=${label}`,
    ) ?? []) {
      found.push(`issue: ${issue.title} ${issue.html_url}`);
    }
  }

  // The newest finished run of each workflow file on the default branch.
  const branch = encodeURIComponent(repo.default_branch);
  const runs =
    api(`repos/${full}/actions/runs?branch=${branch}&per_page=100`)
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
    api(
      `repos/${full}/actions/runs?status=startup_failure&created=>=${week}&per_page=100`,
    )?.workflow_runs ?? [];
  for (const path of new Set<string>(refused.map((run: any) => run.path))) {
    const last = refused.find((run: any) => run.path === path);
    found.push(`would not start: ${path} ${last.html_url}`);
  }

  for (const pull of api(`repos/${full}/pulls?state=open&per_page=100`) ?? []) {
    if (pull.user.login === "dependabot[bot]" && pull.created_at < week) {
      found.push(
        `update open over ${STUCK_DAYS} days: ${pull.title} ${pull.html_url}`,
      );
    }
  }

  const alertsPath = `repos/${full}/dependabot/alerts?state=open&per_page=100`;
  const packages = api(alertsPath, true);
  if (packages === null) {
    const known =
      hasException(full, repo.default_branch, "C3.1") && alertsOff(full);
    if (!known) unread.push(alertsPath);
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
      api(`repos/${full}/${kind}/alerts?state=open&per_page=100`, true) ?? [];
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
  const repos = api(`${path}&per_page=100`);
  if (repos === null) continue;
  for (const repo of repos) {
    if (repo.archived || repo.owner.login !== owner) continue;
    const found = check(repo);
    total += found.length;
    if (found.length > 0)
      console.log(
        `${repo.full_name}\n${found.map((f) => `  ${f}`).join("\n")}`,
      );
  }
}

// A read that failed is not a clean result.
for (const path of unread) console.log(`could not read ${path}`);
if (total === 0 && unread.length === 0) console.log("Nothing needs attention.");
process.exit(total > 0 || unread.length > 0 ? 1 : 0);
