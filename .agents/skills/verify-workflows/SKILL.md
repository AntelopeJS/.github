---
name: verify-workflows
description: Check a change in AntelopeJS/.github (the shared workflows, the release train and the scripts that test them) before pushing. Use it to pick the one command that checks what your diff touched.
---

# Verify a change in AntelopeJS/.github

The `Checks` workflow runs every check below in full on each pull request and in the merge queue. Locally, run only the rows your diff touches.

## Setup

Once per checkout, with Node.js 26 and pnpm, at the version `packageManager` pins. The install also brings the tools the tests drive, at the versions CI pins: release-it 19.2.4, Renovate 44.247.1 and pnpm (10.20.0) sit in the private workspace package `scripts/test-tools`. actionlint and shellcheck go in a scratch prefix:

```sh
pnpm install --frozen-lockfile --ignore-scripts
t="$PWD/scripts/test-tools/node_modules"
tools="${TMPDIR:-$HOME/tmp}/verify-workflows-tools"
mkdir -p "$tools"
curl -fsSLo "$tools/actionlint.tgz" https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz
echo "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8  $tools/actionlint.tgz" | sha256sum -c --quiet
tar -xzf "$tools/actionlint.tgz" -C "$tools" actionlint
curl -fsSL https://github.com/koalaman/shellcheck/releases/download/v0.11.0/shellcheck-v0.11.0.linux.x86_64.tar.xz | tar -xJ -C "$tools"
export PATH="$tools/shellcheck-v0.11.0:$PATH"
```

`shellcheck --version` prints `0.11.0` once `PATH` is set. actionlint skips every shell rule when no `shellcheck` is on `PATH`, and the CI runners have one.

## What to run for your change

`<dir>` is the `scripts/` folder that owns the change: `ci-gates`, `ci-metrics`, `ci-tier`, `ci-verdict`, `interface-consumers`, `module-locks` or `release-train`. Each test row runs one file with at most 4 workers. Name the test file next to the code you changed. `pnpm test` runs every suite, as CI does.

| Change | Command |
| --- | --- |
| A TypeScript file under `scripts/`, or `scripts/ci-gates/*.mjs` | `pnpm exec oxlint <files>`, `pnpm exec oxfmt --check <files>`, then `pnpm run typecheck` |
| A test or source of `release-train` | `RELEASE_IT="$t/release-it/bin/release-it.js" node --test --test-concurrency=4 scripts/release-train/<file>.test.ts` |
| A test or source of `module-locks` | `LOG_LEVEL=warn RENOVATE_MODULES="$t" node --test --test-concurrency=4 scripts/module-locks/<file>.test.ts` |
| A test or source of `ci-tier` or `interface-consumers` | `PNPM="$t/.bin/pnpm" node --test --test-concurrency=4 scripts/<dir>/<file>.test.ts` |
| A test or source of `ci-gates`, `ci-metrics` or `ci-verdict` | `node --test --test-concurrency=4 scripts/<dir>/<file>.test.ts` |
| A workflow under `.github/workflows/` | Lint: `"$tools/actionlint" <files>`, adding `-ignore SC2016` only for `ci-node.yml` and `ci-tier-checks.yml`, as `ci-tier-checks.yml` does. Test: `RELEASE_IT="$t/release-it/bin/release-it.js" node --test --test-concurrency=4 'scripts/release-train/workflows*.test.ts' scripts/release-train/caller.test.ts`, which read every workflow (runners, gates, publish steps, app tokens and their permissions). Then run each test that names the file, `grep -l '<file>.yml' scripts/*/*.test.ts`, with its folder's row: `ci-node.yml` alone is read by tests in `ci-tier`, `ci-verdict`, `module-locks` and `release-train`. |
| `scripts/release-train/frozen-caller.yml` | `RELEASE_IT="$t/release-it/bin/release-it.js" node --test --test-concurrency=4 scripts/release-train/caller.test.ts` |
| `renovate.json5` | `LOG_LEVEL=warn "$t/.bin/renovate-config-validator" --strict --no-global renovate.json5`, then the `module-locks` row with `'scripts/module-locks/renovate-preset*.test.ts'` |
| `package.json`, `pnpm-lock.yaml`, a config of the guardrail pack (`oxlint.config.ts`, `oxfmt.config.ts`, `knip.config.ts`, `tsconfig.json`) | `pnpm install --frozen-lockfile --ignore-scripts && pnpm run checks` |
| Markdown (`README.md`, `CONTRIBUTING.md`, `profile/`, community files) | No local command. Read the rendered file. The weekly `link-rot.yml` checks the external links of `README.md` alone. |

A change to a reusable workflow (`on: workflow_call`) keeps every input, default, secret and permission, as `AGENTS.md` says. `caller.test.ts` and `workflows*.test.ts` enforce part of that rule.

## Services

No test needs a service. The tests stub git, GitHub and npm themselves. The `interface-consumers` tests drive git and a package manager on local fixture repositories, with no network.

## Left to CI

Read these results on your pull request. Rerun only the scoped row of a check that failed, to reproduce it.

- `Checks` (`checks.yml`, on pull requests and the merge queue). Seven legs run on Linux: `ci-gates`, `ci-metrics`, `ci-tier`, `ci-verdict`, `interface-consumers`, `module-locks` and `release-train`. Each leg tests and actionlints its folder, and `release-train` also runs `pnpm run checks`, the guardrail pack, without the suites, which their own legs run. The `checks` job fails when a leg did not succeed. It is the check the merge queue requires.
- `ci-metrics-nightly.yml`, `verdict-conformance.yml` and `template-demo-sync.yml` also run on a pull request that touches their paths, and nightly or hourly on schedule.
- The schedule-only runs: `link-rot.yml`, `templates-fresh-clone.yml` and `renovate-sweep.yml`.
- How a reusable workflow behaves inside a caller (Windows legs, browser suites, releases). Nothing here runs it. It reaches callers once it merges, because `move-v2.yml` moves the `v2` tag to a merge that touches the workflows, the actions, `scripts/ci-gates` or `scripts/interface-consumers`. To roll a bad change back, dispatch Move v2 with the last good commit of `main`: `gh workflow run move-v2.yml -f commit=<sha>`, and revert the change on `main`.

## Done

The change is checked when every row its diff touches passed, with the command and its output shown. A row that could not run says why in the report.
