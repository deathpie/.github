# Agent instructions

This repository holds the account-wide GitHub defaults for `deathpie` and the repository standard
that applies to the account.

## Layout

- `README.md`, `CONTRIBUTING.md`, `SUPPORT.md`: the community defaults GitHub copies into any
  repository of this account that has no local equivalent.
- `.github/pull_request_template.md`, `.github/ISSUE_TEMPLATE/`: the default forms.
- `standards/core.md`: the shared core standard. Byte-identical in five owner repositories.
- `standards/owner.md`: the rules for this account on top of the core.
- `scripts/core-drift.ts`: compares the three personal copies of `core.md`.
- `scripts/agent-files.ts`: validates the skill files and their `.claude` symlinks.
- `.github/workflows/checks.yml`: the required `check` job, which runs `just check`.
- `.github/workflows/dependabot-automerge.yml`: arms native auto-merge for Dependabot minor and
  patch updates and holds majors.
- `docs/exceptions.md`: rules this repository cannot meet, with reasons and revisit dates.
- `favicon.svg`: the T3 Code project icon.

## Commands

- `just` lists the recipes.
- `just fmt` formats the repository; `just fmt-check` reports files that need it.
- `just lint` runs `actionlint` and `zizmor` over the workflows.
- `just agent-files` checks `.agents/skills` against `.claude/skills`.
- `just check` is the gate: `fmt-check`, `lint`, `agent-files` and `test`.
- `just core-drift` compares `standards/core.md` with the other two personal owners. It needs `gh`
  logged in, so it runs locally only and is not a required check. The work-side copies are deliberately not checked; the homelab owner can ask for a one-time look.

## Invariants

- `standards/core.md` stays byte-identical across all five owner `.github` repositories. Never
  edit it in one repository alone: change it in one pull request per owner with the same content,
  and run `just core-drift`, which checks the three personal copies. An owner standard may tighten a core rule, and may
  loosen only the rules marked **(profile)**.
- `standards/core.md` and `scripts/core-drift.ts` are excluded from formatting in
  `.prettierignore`. Do not "fix" them.
- The README section "Shared defaults" describes how GitHub propagates these files. Keep it
  accurate; it is not marketing copy.

## Never

- Push to `main`. It is a public repository with a ruleset: work on a branch and merge a pull
  request.
- Change GitHub settings, repository visibility or access from a workflow, script or agent run.
  The one exception is `just fleet-fix --apply`, when the owner asks for it.
- Commit credentials, tokens, personal identifiers or local machine state.

## Auditing

`just fleet-audit` checks every `deathpie` repository against `standards/core.md` and
`standards/owner.md` and exits 1 on a gap. `just fleet-audit --timing` adds the C5.1 median pull
request CI wall time; `--owner <owner>` narrows the scope and `--json` prints machine output.
A gap recorded in a repository's `docs/exceptions.md` is reported as excepted, not a failure.
The audit is read-only, needs `gh`
logged in, and runs locally rather than in CI.
It reads only `deathpie`, `awepeeps` and `sakuragaoka-homelab`; do not add a work owner.

`just fleet-fix` lists the gaps it can fix for `deathpie`, `awepeeps` and `sakuragaoka-homelab`, and
changes nothing. `just fleet-fix --apply` fixes them: squash-only merging, deleting merged branches,
"Update branch", wiki and Projects off, Dependabot alerts and security fixes, pinned Actions, and a
missing `protect-main` ruleset on a public repository.
Everything else the audit reports needs a person. Run it after creating a repository; GitHub Free has
no organization or account default for these settings. This is the only copy.

`just fleet-health` lists what went wrong on its own in the same three owners: checks failing on the
default branch, workflows GitHub would not start, issues the workflows opened, Dependabot updates open
for over a week, and open security alerts. It only reads, and exits 1 when something needs a person.
