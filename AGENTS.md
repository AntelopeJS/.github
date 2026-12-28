# AGENTS.md

This repository holds the AntelopeJS organization defaults: the community health files and `profile/`, the reusable workflows of `.github/workflows/` that other repositories call, and the release train of `scripts/release-train/`. `README.md` documents every workflow and its inputs, and `CONTRIBUTING.md` the caller examples.

## Callers

Every repository calls the shared workflows at the `v2` tag, as in `AntelopeJS/.github/.github/workflows/ci-node.yml@v2`. `move-v2.yml` moves the tag to each merge on `main` that touches `.github/workflows/**`, `.github/actions/**`, `scripts/ci-gates/**`, `scripts/interface-consumers/**` or `scripts/ci-metrics/json.ts`, once `checks` passed on that commit, so such a change reaches every caller when it merges. A dispatch of Move v2 with a commit of `main` moves the tag there, and that is the rollback. The callers are frozen: a change keeps every existing input, default, secret and permission as they are, so each caller keeps working without an edit. Release and next-sync callers forward `RELEASE_APP_ID` and `RELEASE_APP_PRIVATE_KEY`, as `antelopejs-sync` writes them. Only the app token pushes commits and tags or writes pull requests. `github.token` writes in three workflows: `bot-branch-cleanup.yml` deletes branches, and `next-sync.yml` and `ci-metrics-nightly.yml` write issues. `scripts/release-train/frozen-caller.yml` is the release caller that `antelopejs-sync` writes, and `caller.test.ts` checks the release workflows against it.

## Checks

The `Checks` workflow runs on every pull request and merge group. It calls the seven `*-checks.yml` workflows, and its `checks` job, the check the merge queue requires, fails when any of them did not succeed. `release-train-checks.yml` runs these, except that each suite runs in the workflow named after its folder. Run them locally with Node.js 26, as CI does, and pnpm 12. `.agents/setup` installs the Node.js 24 of `.nvmrc`, which `antelopejs-sync` writes, so run `nvm install 26` first.

`pnpm run checks` runs the guardrail pack of `@antelopejs/tooling-configs`. It typechecks the `scripts/` projects with `tsc -b`, lints with oxlint, checks the formatting with oxfmt, runs knip, and checks file sizes and suppressions. It also checks the lockfile and the dependency ranges, and it runs `pnpm test`. `pnpm test` runs the `*.test.ts` suites of each `scripts/` folder, driven by the pnpm 10, release-it 19 and Renovate 44 that `scripts/test-tools` pins. `pnpm run format` writes the formatting the check wants.

```sh
pnpm install --frozen-lockfile
pnpm run checks
actionlint .github/workflows/*.yml
```

Use actionlint 1.7.12, the version CI pins.

<!-- antelopejs-guardrails:start -->
<!-- Managed by @antelopejs/tooling-configs. `antelopejs-sync` rewrites everything between these markers; write repository-specific guidance outside them. -->

## Guardrails

CI runs `pnpm run checks` in full on every pull request and reports what failed. The commit hook formats and lints the staged files. Locally, check only what you touched, one test file and not the suite, as the [`verify-workflows`](.agents/skills/verify-workflows/SKILL.md) skill says.

### Comments

Say it in code: a constraint in a type, a lint rule or a test, a public item's contract in TSDoc. Other comments are lint directives naming their rules, `@ts-expect-error <reason>`, `SAFETY: <reason>` above a type assertion, and license or tool directives. A reason states what the code does now.

### Tests

Each test names the wrong implementation it fails on, or is deleted. Drive behaviour through the public interface. An invariant over many files is a lint rule.

### Review

No tool checks these:

- A type guard checks the nested elements and values it claims.
- A no-upward import rule rejects same-tier peers; probe it with an import.
- A finding only an evasion or a patched internal can trigger goes under Attention and never blocks.

### Suppressions

`guardrails.suppressions.json` caps lint directives, `@ts-expect-error`, `SAFETY:` comments and rules a lint config turns off. Over a cap, fix the code or remove another suppression of that kind; only the operator raises a number. After removing suppressions, run `pnpm run suppressions:update` and commit the file.

### Budgets

`guardrails.budgets.json` holds performance budgets, every number a ceiling the tests read. Bring a measurement back under its budget; a pull request that raises one fails `checks` unless a commit message or the pull request body has a `Budget-Raise: <reason>` line.

<!-- antelopejs-guardrails:end -->
