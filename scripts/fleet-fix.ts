#!/usr/bin/env bun
// Fix the repository settings that fleet-audit reports as gaps.
//
// GitHub Free has no organization or account default for these settings, so
// this applies them repository by repository. It lists the changes and stops;
// `--apply` makes them. The audit decides what is wrong, so the rules and the
// docs/exceptions.md handling stay in one place. Gaps with no fix here need a
// person and stay in the audit.
//
// It covers the personal account and its two organizations from this one copy.
// The work owners that fleet-audit also knows are left out on purpose.
import { tmpdir } from "node:os";
import { join } from "node:path";

const owners = ["deathpie", "awepeeps", "sakuragaoka-homelab"];

type Fix = {
  method: "PATCH" | "POST" | "PUT";
  path: string;
  body: Record<string, unknown>;
};

type Fixer = Fix | ((repo: string) => Fix | null);

function ghJson(path: string): any {
  const p = Bun.spawnSync(["gh", "api", path], {
    cwd: tmpdir(),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (p.exitCode !== 0) return null;
  try {
    return JSON.parse(p.stdout.toString());
  } catch {
    return null;
  }
}

// Keep every rule as returned; only clear the up-to-date requirement.
function clearStrictRuleset(repo: string): Fix | null {
  const rulesets = ghJson(`repos/${repo}/rulesets`);
  if (!Array.isArray(rulesets)) return null;
  const protectMain = rulesets.find(
    (ruleset: any) =>
      ruleset.name === "protect-main" &&
      (ruleset.source_type ?? "Repository") === "Repository",
  );
  if (!protectMain) return null;
  const detail = ghJson(`repos/${repo}/rulesets/${protectMain.id}`);
  if (!detail) return null;
  if (!Array.isArray(detail.rules)) return null;
  const strict = detail.rules.some(
    (rule: any) =>
      rule.type === "required_status_checks" &&
      rule.parameters?.strict_required_status_checks_policy === true,
  );
  if (!strict) return null;
  const rules = detail.rules.map((rule: any) =>
    rule.type === "required_status_checks"
      ? {
          ...rule,
          parameters: {
            ...rule.parameters,
            strict_required_status_checks_policy: false,
          },
        }
      : rule,
  );
  return {
    method: "PUT",
    path: `/rulesets/${protectMain.id}`,
    body: {
      name: detail.name,
      target: detail.target,
      enforcement: detail.enforcement,
      bypass_actors: detail.bypass_actors ?? [],
      conditions: detail.conditions,
      rules,
    },
  };
}

const setting = (body: Record<string, unknown>): Fix => ({
  method: "PATCH",
  path: "",
  body,
});

// Required status checks are left out: a new repository may not have the
// workflows yet, and requiring a check that never runs blocks every merge.
const protectMain = {
  name: "protect-main",
  target: "branch",
  enforcement: "active",
  bypass_actors: [],
  conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
  rules: [
    { type: "deletion" },
    { type: "non_fast_forward" },
    { type: "required_signatures" },
    {
      type: "pull_request",
      parameters: {
        allowed_merge_methods: ["squash"],
        dismiss_stale_reviews_on_push: true,
        require_code_owner_review: false,
        require_last_push_approval: false,
        required_approving_review_count: 0,
        required_review_thread_resolution: false,
      },
    },
  ],
};

// Keys are fleet-audit's gap messages.
const fixes: Record<string, Fixer> = {
  "not squash-only": setting({
    allow_squash_merge: true,
    allow_merge_commit: false,
    allow_rebase_merge: false,
  }),
  "no delete-branch": setting({ delete_branch_on_merge: true }),
  "no update-branch": setting({ allow_update_branch: true }),
  "wiki on": setting({ has_wiki: false }),
  "projects on": setting({ has_projects: false }),
  "dependabot alerts off": {
    method: "PUT",
    path: "/vulnerability-alerts",
    body: {},
  },
  "security fixes off": {
    method: "PUT",
    path: "/automated-security-fixes",
    body: {},
  },
  // Every repository here allows all actions. Check this body if one restricts them.
  "sha pinning not required": {
    method: "PUT",
    path: "/actions/permissions",
    body: { enabled: true, sha_pinning_required: true },
  },
  "no protect-main ruleset": {
    method: "POST",
    path: "/rulesets",
    body: protectMain,
  },
  "validity checks off": setting({
    security_and_analysis: {
      secret_scanning_validity_checks: { status: "enabled" },
    },
  }),
  "ruleset requires up to date": clearStrictRuleset,
};

const usage = (message: string): never => {
  console.error(`fleet-fix: ${message}`);
  console.error("usage: bun scripts/fleet-fix.ts [--apply] [--owner <owner>]");
  process.exit(2);
};

let apply = false;
let scope = owners;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === "--apply") apply = true;
  else if (argv[i] === "--owner") {
    const owner = argv[(i += 1)] ?? "";
    if (!owners.includes(owner))
      usage(`--owner takes one of ${owners.join(", ")}`);
    scope = [owner];
  } else usage(`unknown argument: ${argv[i]}`);
}

// The audit exits 1 when it finds gaps, so judge it by its output.
function audit(owner: string): any[] {
  const p = Bun.spawnSync(
    [
      "bun",
      join(import.meta.dir, "fleet-audit.ts"),
      "--json",
      "--owner",
      owner,
    ],
    { stdout: "pipe", stderr: "inherit" },
  );
  try {
    return JSON.parse(p.stdout.toString()).repos;
  } catch {
    console.error(`fleet-fix: the audit of ${owner} gave no result`);
    process.exit(1);
  }
}

// gh runs from the temp directory for the same reason as in fleet-audit.
function send(repo: string, fix: Fix): string | null {
  const p = Bun.spawnSync(
    ["gh", "api", "-X", fix.method, `repos/${repo}${fix.path}`, "--input", "-"],
    {
      cwd: tmpdir(),
      stdin: Buffer.from(JSON.stringify(fix.body)),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (p.exitCode !== 0) return p.stderr.toString().trim();
  // The security endpoints answer with no body; a second preview confirms those.
  const reply = p.stdout.toString().trim();
  if (!reply) return null;
  // GitHub can accept a request and ignore a field, so check what it kept.
  const kept = JSON.parse(reply);
  const ignored = Object.keys(fix.body).filter(
    (key) => typeof fix.body[key] === "boolean" && kept[key] !== fix.body[key],
  );
  return ignored.length > 0
    ? `GitHub did not keep ${ignored.join(", ")}`
    : null;
}

let found = 0;
let failed = 0;
for (const owner of scope) {
  for (const report of audit(owner)) {
    if (report.error) {
      console.error(`${report.repo}\tFAILED\t${report.error}`);
      failed += 1;
      continue;
    }
    for (const gap of report.gaps) {
      const entry = fixes[gap.message];
      if (!entry || gap.excepted) continue;
      const fix = typeof entry === "function" ? entry(report.repo) : entry;
      if (!fix) {
        console.error(
          `${report.repo}\tFAILED\t${gap.message}: could not read ruleset`,
        );
        failed += 1;
        continue;
      }
      found += 1;
      const error = apply ? send(report.repo, fix) : null;
      if (error) failed += 1;
      const state = error ? "FAILED" : apply ? "fixed" : "would fix";
      console.log(
        [report.repo, state, gap.message, error].filter(Boolean).join("\t"),
      );
    }
  }
}

if (found === 0 && failed === 0) console.log("Nothing to fix.");
else if (!apply && found > 0)
  console.log(`\n${found} to fix. Run again with --apply to change them.`);
process.exit(failed > 0 ? 1 : 0);
