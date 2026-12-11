# AGENTS.md

This repository holds the AntelopeJS organization defaults: the community health files and `profile/`, the reusable workflows of `.github/workflows/` that other repositories call, and the release train of `scripts/release-train/`. `README.md` documents every workflow and its inputs, and `CONTRIBUTING.md` the caller examples.

## Callers

Every repository calls the shared workflows at the `v2` tag, as in `AntelopeJS/.github/.github/workflows/ci-node.yml@v2`. A change on `main` reaches no caller until the tag moves, and `v2` moves only when Antony says so. The callers are frozen: a change keeps every existing input, default, secret and permission as they are, so each caller keeps working without an edit. Release and next-sync callers forward `RELEASE_APP_ID` and `RELEASE_APP_PRIVATE_KEY`, as `antelopejs-sync` writes them. The app token is the only write token. `scripts/release-train/frozen-caller.yml` is the release caller that `antelopejs-sync` writes, and `caller.test.ts` checks the release workflows against it.

## Checks

The `Checks` workflow runs on every pull request and merge group. It calls the seven `*-checks.yml` workflows, and its `checks` job, the check the merge queue requires, fails when any of them did not succeed. `release-train-checks.yml` runs these. Run them locally with Node.js 26 and pnpm 12. `pnpm run checks` runs oxlint with the full `antelopePreset()` of `@antelopejs/tooling-configs`, anti-slop and complexity rules included, over `scripts/**/*.ts` and `scripts/ci-gates/*.mjs` with the `SAFETY:` rule on:

```sh
pnpm install --frozen-lockfile
pnpm run checks
tools=$(mktemp -d)
npm install --no-save --no-audit --no-fund --silent --prefix "$tools" typescript@5.9.3 @types/node@24.10.1 release-it@19.2.4
"$tools/node_modules/.bin/tsc" -p scripts/release-train/tsconfig.json --typeRoots "$tools/node_modules/@types"
RELEASE_IT="$tools/node_modules/release-it/bin/release-it.js" node --test 'scripts/release-train/*.test.ts'
actionlint .github/workflows/*.yml
```

`RELEASE_IT` names the `bin/release-it.js` of release-it 19, which the stable release tests drive. Use actionlint 1.7.12, the version CI pins.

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
