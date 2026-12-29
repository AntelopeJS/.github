import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { describe, test } from "node:test";
import { keyValues as outputsOf } from "../ci-tier/helpers/workflow.ts";
import { readText } from "./helpers/read.ts";
import {
  commitFiles,
  git,
  hermeticGit,
  root,
  runStep,
  stubs,
  workflowText,
} from "./workflows-helpers.ts";
import type { StepResult } from "./workflows-helpers.ts";

const move = workflowText("move-v2.yml");

const bin = stubs("move-v2-bin", {
  gh: [
    "#!/bin/sh",
    'echo "$*" >> "$GH_LOG"',
    "while [ $# -gt 0 ]; do",
    '  if [ "$1" = --jq ]; then printf \'%s\' "$FAKE_CHECK_RUNS" | jq -r "$2"; exit; fi',
    "  shift",
    "done",
    "exit 1",
  ],
});

const checkRuns = (...runs: [string, string][]): string =>
  JSON.stringify({
    check_runs: runs.map(([conclusion, started]) => ({
      name: "checks",
      conclusion,
      started_at: started,
    })),
  });

/** A bare origin whose main holds `first`, `second` and `third`, and a runner clone of it with v2 at `first`. */
interface Fixture {
  bare: string;
  runner: string;
  first: string;
  second: string;
  third: string;
  ghLog: string;
  summary: string;
}

let fixtures = 0;
function fixture(v2: "first" | "third" = "first"): Fixture {
  fixtures += 1;
  const bare = join(root, `move-v2-${fixtures}.git`);
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
  const seed = join(root, `move-v2-${fixtures}-seed`);
  git(root, "clone", "--quiet", bare, seed);
  const first = commitFiles(seed, "feat: first", { "a.txt": "1\n" });
  const second = commitFiles(seed, "feat: second", { "a.txt": "2\n" });
  const third = commitFiles(seed, "feat: third", { "a.txt": "3\n" });
  git(seed, "tag", "v2", v2 === "first" ? first : third);
  git(seed, "push", "--quiet", "origin", "main", "--tags");
  const runner = join(root, `move-v2-${fixtures}-runner`);
  git(root, "clone", "--quiet", bare, runner);
  const ghLog = join(root, `move-v2-${fixtures}-gh.log`);
  writeFileSync(ghLog, "");
  const summary = join(root, `move-v2-${fixtures}-summary.md`);
  writeFileSync(summary, "");
  return { bare, runner, first, second, third, ghLog, summary };
}

const v2Of = (repo: Fixture): string =>
  git(repo.bare, "rev-parse", "refs/tags/v2^{commit}");

/** The two steps of one job run: Pick always, Move v2 only when Pick chose a target. */
interface Run {
  pick: StepResult;
  moved: StepResult | undefined;
}

function run(repo: Fixture, env: Record<string, string>): Run {
  const common = {
    ...hermeticGit,
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    GH_LOG: repo.ghLog,
    GH_REPO: "AntelopeJS/.github",
    DEFAULT_BRANCH: "main",
    GITHUB_STEP_SUMMARY: repo.summary,
  };
  const pick = runStep(move, "Pick the commit v2 moves to", repo.runner, {
    ...common,
    ...env,
  });
  const { target = "", current = "" } = outputsOf(pick.outputs);
  if (pick.status !== 0 || target === "") return { pick, moved: undefined };
  const moved = runStep(move, "Move v2", repo.runner, {
    ...common,
    TARGET: target,
    CURRENT: current,
    GITHUB_TOKEN: "dummy",
  });
  return { pick, moved };
}

const push = (repo: Fixture, sha: string, runs: string) =>
  run(repo, { EVENT: "push", SHA: sha, COMMIT: "", FAKE_CHECK_RUNS: runs });

const dispatch = (repo: Fixture, commit: string, runs = checkRuns()) =>
  run(repo, {
    EVENT: "workflow_dispatch",
    SHA: repo.third,
    COMMIT: commit,
    FAKE_CHECK_RUNS: runs,
  });

test("a push that touches a script an action runs at v2, or a file that script imports, moves v2", () => {
  const paths = [
    ...move
      .slice(0, move.indexOf("workflow_dispatch:"))
      .matchAll(/^ {6}- (\S+)$/gm),
  ].map(([, glob = ""]) => glob);
  const read = new Set([
    "scripts/ci-gates/bin.mjs",
    "scripts/interface-consumers/interface-consumers.ts",
  ]);
  for (const file of read) {
    assert.ok(
      paths.some((glob) => posix.matchesGlob(file, glob)),
      `${file} is in the paths of move-v2.yml`,
    );
    const source = readText(new URL(`../../${file}`, import.meta.url));
    for (const [, imported = ""] of source.matchAll(/ from "(\.[^"]+)"/g))
      read.add(posix.join(posix.dirname(file), imported));
  }
  assert.ok(read.has("scripts/ci-metrics/json.ts"));
});

describe("move-v2.yml", () => {
  test("a push whose checks run succeeded moves v2 to that commit and says so in the summary", () => {
    const repo = fixture();
    const { pick, moved } = push(
      repo,
      repo.second,
      checkRuns(["success", "2026-01-01T00:00:00Z"]),
    );
    assert.equal(pick.status, 0, pick.stderr);
    assert.equal(moved?.status, 0, moved?.stderr);
    assert.equal(v2Of(repo), repo.second);
    assert.equal(
      readText(repo.summary).trim(),
      `Moved v2 from ${repo.first} to ${repo.second}.`,
    );
  });

  test("a push whose latest checks run failed leaves v2 where it is, even when an older run succeeded", () => {
    const repo = fixture();
    const { pick, moved } = push(
      repo,
      repo.second,
      checkRuns(
        ["success", "2026-01-01T00:00:00Z"],
        ["failure", "2026-01-01T01:00:00Z"],
      ),
    );
    assert.equal(pick.status, 1);
    assert.equal(moved, undefined);
    assert.match(pick.stdout, new RegExp(`::error::${repo.second} `));
    assert.match(pick.stdout, new RegExp(`v2 stays at ${repo.first}`));
    assert.match(pick.stdout, /commit=\w+/);
    assert.equal(v2Of(repo), repo.first);
  });

  test("a push with no checks run, as one that bypassed the merge queue has, leaves v2 where it is", () => {
    const repo = fixture();
    const { pick, moved } = push(repo, repo.second, checkRuns());
    assert.equal(pick.status, 1);
    assert.equal(moved, undefined);
    assert.equal(v2Of(repo), repo.first);
  });

  test("a push when v2 is already ahead of the pushed commit leaves v2 and exits 0", () => {
    const repo = fixture("third");
    const { pick, moved } = push(
      repo,
      repo.second,
      checkRuns(["success", "2026-01-01T00:00:00Z"]),
    );
    assert.equal(pick.status, 0, pick.stderr);
    assert.equal(moved, undefined);
    assert.equal(v2Of(repo), repo.third);
    assert.match(readText(repo.summary), /Left v2 at /);
  });

  test("a push of the commit v2 already points at neither reads the checks nor pushes", () => {
    const repo = fixture();
    const { pick, moved } = push(repo, repo.first, checkRuns());
    assert.equal(pick.status, 0, pick.stderr);
    assert.equal(moved, undefined);
    assert.equal(readText(repo.ghLog), "");
    assert.equal(v2Of(repo), repo.first);
  });

  test("a dispatch to an older commit of main moves v2 back without reading the checks", () => {
    const repo = fixture("third");
    const { pick, moved } = dispatch(
      repo,
      repo.first,
      checkRuns(["failure", "2026-01-01T00:00:00Z"]),
    );
    assert.equal(pick.status, 0, pick.stderr);
    assert.equal(moved?.status, 0, moved?.stderr);
    assert.equal(v2Of(repo), repo.first);
    assert.equal(readText(repo.ghLog), "");
  });

  test("a dispatch to a commit that is not on main fails and leaves v2", () => {
    const repo = fixture();
    git(repo.runner, "switch", "--quiet", "--create", "side");
    const side = commitFiles(repo.runner, "feat: side", { "b.txt": "x\n" });
    const { pick, moved } = dispatch(repo, side);
    assert.equal(pick.status, 1);
    assert.equal(moved, undefined);
    assert.match(
      pick.stdout,
      new RegExp(`::error::${side} is not a commit of`),
    );
    assert.equal(v2Of(repo), repo.first);
  });

  test("a dispatch to a value that resolves to no commit fails and leaves v2", () => {
    const repo = fixture();
    for (const commit of ["", "deadbeef", "main", "--help"]) {
      const { pick, moved } = dispatch(repo, commit);
      assert.equal(pick.status, 1, commit);
      assert.equal(moved, undefined, commit);
      assert.equal(v2Of(repo), repo.first, commit);
    }
  });

  test("a refused push to the tag fails the move and names the ruleset that must let the app through", () => {
    const repo = fixture();
    writeFileSync(
      join(repo.bare, "hooks", "update"),
      '#!/bin/sh\necho "protected" >&2\nexit 1\n',
    );
    chmodSync(join(repo.bare, "hooks", "update"), 0o755);
    const { moved } = push(
      repo,
      repo.second,
      checkRuns(["success", "2026-01-01T00:00:00Z"]),
    );
    assert.equal(moved?.status, 1);
    assert.match(
      moved?.stdout ?? "",
      /::error::.*protect v tags.*antelopejs-release/,
    );
    assert.equal(v2Of(repo), repo.first);
  });

  test("checks out with full history (which fetches tags), mints a revocable app token, and runs no step after Move v2", () => {
    assert.match(move, /^ {10}fetch-depth: 0$/m);
    assert.match(move, /uses: actions\/create-github-app-token@/);
    const steps = move.split("\n      - ").slice(1);
    assert.ok(steps.at(-1)?.startsWith("name: Move v2\n"));
  });
});
