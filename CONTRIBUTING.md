# Contributing to AntelopeJS

Thank you for helping improve AntelopeJS.

## Before you start

- Search existing issues and discussions before opening a new one.
- Use an issue to discuss substantial features or behavior changes first.
- Report vulnerabilities privately as described in [SECURITY.md](https://github.com/AntelopeJS/.github/blob/main/SECURITY.md).
- Follow our [Code of Conduct](https://github.com/AntelopeJS/.github/blob/main/CODE_OF_CONDUCT.md).

## Development

Each repository documents its prerequisites and commands in its README. Most
AntelopeJS JavaScript projects use Node.js and pnpm.

1. Fork or clone the repository.
2. Create a focused branch from the default branch.
3. Install dependencies with `pnpm install --frozen-lockfile`.
4. Make the smallest change that solves the problem.
5. Run `pnpm run checks`, the repository's complete, read-only validation gate.
6. Add or update documentation and tests when behavior changes.

Do not commit generated artifacts, credentials, or unrelated formatting
changes unless the repository explicitly requires them.

### The `pnpm run checks` contract

Every repository defines a `checks` script that runs its whole gate:
`typecheck`, `lint`, `format:check`, `knip`, `test`, `size`, `suppressions` and
`sync:check`. `size` enforces the file size limit, `suppressions` fails when a
count rises above its ceiling in `guardrails.suppressions.json`, and
`sync:check` fails when the files written by the
[guardrail pack](https://github.com/AntelopeJS/tooling-configs#guardrail-pack)
drift. The script must not modify files, and it exits with a non-zero status
when a check fails.

CI runs `pnpm install --frozen-lockfile` then `pnpm run checks`, plus optional
documentation checks, services, and extra commands. A green local `checks`
predicts green CI when those optional checks also pass. Node.js comes from
`.nvmrc` (`24`) unless the caller passes `node-versions`. pnpm comes from the
`packageManager` field in `package.json`.

### Guardrail pack

`@antelopejs/tooling-configs` owns the lint and format presets, the git hooks,
the `checks` scripts, `.nvmrc` and `guardrails.suppressions.json`. Run
`pnpm exec antelopejs-sync` to write them, then `pnpm install`. Do not edit
these files by hand. `sync:check` reports any difference. After you remove a
suppression, `pnpm run suppressions:update` lowers its ceiling.

### Git hooks

Do not hand-write a `lefthook.yml`; `antelopejs-sync` writes it. Its pre-commit
hook runs `oxfmt` and `oxlint` on staged files. No hook runs the size check,
`typecheck` or the tests: CI runs them.

### Comments

Write no comments except TSDoc (`/** */`) on public contracts and a
`SAFETY: <reason>` comment on a type assertion. Encode any other constraint in a
type, a lint rule, or a test. The `antelopejs/no-comments` lint rule enforces
this. It also accepts tool directives such as `oxlint-disable` and
`@ts-expect-error <reason>`.

### File size limit

An authored file may hold at most 20,000 bytes (about 5,000 tokens), tests
included, and at most 500 lines (`max-lines`). Generated code, fixtures,
lockfiles, `CHANGELOG.md` and Markdown are excluded. No file is exempt from the
limit: split an oversize file by responsibility.

## Commits and pull requests

Use [Conventional Commits](https://www.conventionalcommits.org/) for commit and
pull request titles, for example `fix(api): handle an empty response`.
CI accepts the types `feat`, `fix`, `refactor`, `perf`, `revert`, `docs`, `test`,
`build`, `ci`, and `chore`, with an optional scope and `!` for breaking changes.

Pull requests should:

- explain the problem and the chosen solution;
- link the relevant issue or discussion;
- call out breaking changes and migration steps;
- include evidence that the change was tested;
- remain small enough to review safely.

Maintainers may ask for changes before merging. AntelopeJS repositories
normally squash pull requests, so the pull request title becomes the commit on
the default branch.

## Shared CI and maintenance workflows

Repositories call `ci-node.yml` through the same `v2` tag as
the [release workflows](#reusable-release-workflows). Call Node CI on the triggers its
[tiers](https://github.com/AntelopeJS/.github/blob/main/README.md#node-ci) read, with the [Renovate sync](https://github.com/AntelopeJS/.github/blob/main/README.md#renovate-sync)
in its own job so that only that job, and only on Renovate pull requests, holds
a write token. It pushes no change to a workflow file: when a
`@antelopejs/tooling-configs` bump moves `ci.yml` or `release.yml`, a person
[lands the sync output](https://github.com/AntelopeJS/.github/blob/main/README.md#renovate-sync):

```yaml
name: ci

on:
  push:
    branches:
      - main
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
  merge_group:
  schedule:
    - cron: "17 3 * * *"
  workflow_dispatch:

permissions:
  contents: read

jobs:
  ci:
    permissions:
      contents: read
    uses: AntelopeJS/.github/.github/workflows/ci-node.yml@v2
    with:
      renovate-sync: false
  renovate-sync:
    if: >-
      github.event_name == 'pull_request'
      && startsWith(github.head_ref, 'renovate/')
      && github.event.pull_request.head.repo.full_name == github.repository
    permissions:
      contents: write
      actions: write
      statuses: write
    uses: AntelopeJS/.github/.github/workflows/ci-renovate-sync.yml@v2
    secrets:
      RELEASE_APP_ID: ${{ secrets.RELEASE_APP_ID }}
      RELEASE_APP_PRIVATE_KEY: ${{ secrets.RELEASE_APP_PRIVATE_KEY }}
  verdict:
    needs: [ci, renovate-sync]
    if: ${{ !cancelled() }}
    permissions: {}
    uses: AntelopeJS/.github/.github/workflows/ci-verdict.yml@v2
    with:
      needs: ${{ toJSON(needs) }}
      required: '["ci"]'
```

Libraries (published npm packages) pass `node-versions` listing every major
Node.js version their `package.json` `engines.node` range allows. For example,
use `node-versions: '[22, 24]'` for `engines.node: ">=22"`:

```yaml
jobs:
  ci:
    permissions:
      contents: read
    uses: AntelopeJS/.github/.github/workflows/ci-node.yml@v2
    with:
      renovate-sync: false
      node-versions: "[22, 24]"
```

Applications keep the `.nvmrc` default.

Optional inputs enable documentation checks, compose services, and commands
after `checks`. See the [workflow inputs](https://github.com/AntelopeJS/.github/blob/main/README.md#node-ci).

`next-sync.yml` serves `cloud` alone, which merges `main` into its `develop`
branch on each push to `main`; a repository on trunk calls no sync. See
[`develop` sync](https://github.com/AntelopeJS/.github/blob/main/README.md#develop-sync).

Use the shared Renovate preset in `renovate.json5`:

```json
{ "extends": ["github>AntelopeJS/.github:renovate.json5"] }
```

Keep only what is specific to the repository in its `renovate.json`; the
[preset](https://github.com/AntelopeJS/.github/blob/main/README.md#renovate-preset) already reads the module versions of
`antelope.config.ts` and the test stacks.

A repository that commits an `antelope-lock/` folder refreshes it daily with
`module-locks-refresh.yml`, passes `module-locks: true` to `ci-node.yml` (or
runs the `module-locks-committed` action after its own install), and commits the
locks of a Renovate bump with `module-locks-renovate.yml`. See [module
locks](https://github.com/AntelopeJS/.github/blob/main/README.md#module-locks) for the caller jobs.

A repository whose bots open pull requests that a person may close unmerged
calls `bot-branch-cleanup.yml` on the `closed` type of `pull_request`, so the
head branch goes with the pull request instead of staying behind. See [bot
branch cleanup](https://github.com/AntelopeJS/.github/blob/main/README.md#bot-branch-cleanup) for the caller.

A repository that publishes an interface calls `interface-consumers.yml` from
its `ci.yml`, so a pull request that changes the interface's public files
builds every repository that consumes it. See [interface
consumers](https://github.com/AntelopeJS/.github/blob/main/README.md#interface-consumers) for the caller job.

## Release channels

Work reaches the npm `next` dist-tag when a maintainer dispatches a preview,
and the `latest` dist-tag when the release train releases it. A push publishes
nothing:

| Source                      | npm dist-tag | Versions                  | Published by                                                                                     |
| --------------------------- | ------------ | ------------------------- | ------------------------------------------------------------------------------------------------ |
| `main` or a `work/*` branch | `next`       | `0.4.3-next.161.g3f9a2c1` | a `release.yml` dispatch with `preview: true`, when the package changed since the current `next` |
| `main`                      | `latest`     | `0.5.0`                   | the release train                                                                                |

Anything merged into `main` must be releasable as stable at any time.

### Reusable release workflows

Repositories call the reusable workflows of this repository,
`release-npm.yml` or its wrappers `release-npm-public.yml` and
`release-npm-private.yml`, from their own `release.yml`. See the
[caller workflow](https://github.com/AntelopeJS/.github/blob/main/README.md#caller-workflow).

Repositories call the shared workflows at the `v2` tag. `move-v2.yml` moves it
to each merge on `main` that changes `.github/workflows/**`,
`.github/actions/**`, `scripts/ci-gates/**`, `scripts/interface-consumers/**` or
`scripts/ci-metrics/json.ts`,
once the `checks` check run of that commit succeeded. A merge through the queue
has that run, so a change reaches every caller as soon as it merges.

To roll `v2` back, dispatch the workflow with a commit of `main`:
`gh workflow run move-v2.yml --repo AntelopeJS/.github -f commit=<sha>`. The
rollback holds until the next merge on those paths moves `v2` again, so revert
the bad change on `main` too. See [Moving v2](https://github.com/AntelopeJS/.github/blob/main/README.md#moving-v2).

`v1` stays frozen for the repositories that
have not synced yet, and is deleted once the rollout is done.

### Working on `main`

1. Open the pull request against `main`. To try it from another repository
   before it merges, add the `preview` label, as described in
   [pull request previews](https://github.com/AntelopeJS/.github/blob/main/README.md#pull-request-previews).
2. When another repository needs the change before a stable release, dispatch
   a preview from `main` after the merge, or from the `work/*` branch before
   it: `gh workflow run release.yml --ref main -f preview=true`. The merge
   itself publishes nothing.
3. The repository that needs the change pins the exact preview on its own
   `main`, as described in [preview versions](https://github.com/AntelopeJS/.github/blob/main/README.md#preview-versions).

A preview writes nothing to git, so `main` keeps the version of the last stable
release in its `package.json`. Cross-repository work never waits for a stable
release or a tarball.

### Releasing

1. Run the [release train](https://github.com/AntelopeJS/.github/blob/main/README.md#release-train) with `plan`. It reads
   `main` since the last stable tag. Leave out with `--exclude` any package
   that should not ship now. Its commits stay on `main` and the next plan
   includes them.
2. Run `go` once a maintainer approves the plan. It releases each dependency
   before the packages that pin its preview. Each stable run releases the
   commit the plan read, replaces the preview pins with stable ranges and
   refuses to publish a version whose `dependencies`, `peerDependencies` or
   `optionalDependencies` still hold a preview.

Title each pull request with its highest change type, `feat!:` when it holds a
breaking change, then `feat:`, then `fix:`. The release train reads each task's
commit from the head of its pull request, so the changelog lists every task. A
breaking change gives a minor release, never a major one. So does a change that
raises an `@antelopejs` floor, moves a runtime dependency to a new major or
raises `engines.node`, whatever its commit type, and the plan lists why under
the package.

### Stable fixes during a cycle

1. Open the fix against `main`. The merge queue squashes it onto `main` once
   the checks pass on the queued result, and it ships with the next release
   train like any other change.
