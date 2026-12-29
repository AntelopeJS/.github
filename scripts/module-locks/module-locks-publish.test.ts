import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "../release-train/helpers/read.ts";
import { root, runStep, write } from "./helpers/workflow.ts";
import {
  AMENDED,
  BASE,
  BRANCH,
  PUBLISH,
  refresh,
} from "./helpers/module-locks.ts";

const QUEUED = {
  mergeQueue: { id: "MQ_1" },
  pullRequest: { autoMergeRequest: null, isInMergeQueue: false },
};
const OPEN = JSON.stringify([{ number: 5, isCrossRepository: false }]);

function publish(env: {
  repository?: string;
  base?: string;
  state?: string;
  open?: string;
  repo?: object;
  refs?: string;
  tip?: string;
}): string[] {
  const temp = mkdtempSync(join(root, "publish-"));
  write(join(temp, "module-locks"), { "body.md": "body\n" });
  const log = join(temp, "gh.log");
  const step = runStep(refresh, PUBLISH, root, {
    RUNNER_TEMP: temp,
    GH_LOG: log,
    GITHUB_REPOSITORY: env.repository ?? "AntelopeJS/api",
    BASE: env.base ?? "main",
    BRANCH,
    TITLE: "build(deps): update the AntelopeJS module locks",
    RUN_URL: "https://example.com/run",
    STATE: env.state ?? "changed",
    GH_OPEN: env.open ?? "[]",
    GH_GRAPHQL: JSON.stringify({ data: { repository: env.repo ?? QUEUED } }),
    GH_REFS: env.refs ?? "[]",
    GH_TIP: env.tip ?? "",
  });
  assert.equal(step.status, 0, step.stderr);
  return existsSync(log) ? readText(log).trimEnd().split("\n") : [];
}

const merges = (calls: string[]): string[] =>
  calls.filter((call) => call.startsWith("gh pr merge"));
const deletes = (calls: string[]): string[] =>
  calls.filter((call) => call.startsWith("gh api -X DELETE"));

describe("module-locks-refresh.yml opens the pull request and turns on its auto-merge", () => {
  test("turns on squash auto-merge on a new pull request when the default branch has a merge queue", () => {
    const calls = publish({});
    assert.ok(calls.some((call) => call.startsWith("gh pr create")));
    assert.deepEqual(merges(calls), [
      "gh pr merge -R AntelopeJS/api 7 --squash --auto",
    ]);
  });

  test("turns on auto-merge on the open pull request it updates", () => {
    assert.deepEqual(merges(publish({ open: OPEN, state: "proposed" })), [
      "gh pr merge -R AntelopeJS/api 5 --squash --auto",
    ]);
  });

  test("leaves a pull request alone that already has auto-merge or sits in the queue", () => {
    assert.deepEqual(
      merges(
        publish({
          open: OPEN,
          repo: {
            ...QUEUED,
            pullRequest: {
              autoMergeRequest: { enabledAt: "now" },
              isInMergeQueue: false,
            },
          },
        }),
      ),
      [],
    );
    assert.deepEqual(
      merges(
        publish({
          open: OPEN,
          repo: {
            ...QUEUED,
            pullRequest: { autoMergeRequest: null, isInMergeQueue: true },
          },
        }),
      ),
      [],
    );
  });

  test("never turns on auto-merge when the default branch has no merge queue", () => {
    assert.deepEqual(
      merges(publish({ repo: { ...QUEUED, mergeQueue: null } })),
      [],
    );
  });

  test("never turns on auto-merge in the repositories the Renovate preset leaves to a person, even with a merge queue", () => {
    for (const repository of [
      "AntelopeJS/k8s-gitops-infra",
      "AntelopeJS/antelope-hardening",
      "AntelopeJS/antelope-compliance",
    ]) {
      assert.deepEqual(merges(publish({ repository })), [], repository);
    }
  });

  test("turns on auto-merge on cloud's pull request into develop, whose merge queue merges it", () => {
    const calls = publish({ repository: "AntelopeJS/cloud", base: "develop" });
    assert.ok(
      calls.some((call) =>
        call.startsWith("gh pr create -R AntelopeJS/cloud --base develop"),
      ),
    );
    assert.deepEqual(merges(calls), [
      "gh pr merge -R AntelopeJS/cloud 7 --squash --auto",
    ]);
  });

  test("opens cloud's pull request into develop, and every other repository's into its default branch", () => {
    const base = (repository: string): string | undefined =>
      runStep(refresh, BASE, root, {
        GITHUB_REPOSITORY: repository,
        DEFAULT_BRANCH: "main",
      }).outputs.base;
    assert.equal(base("AntelopeJS/cloud"), "develop");
    for (const repository of [
      "AntelopeJS/api",
      "AntelopeJS/k8s-gitops-infra",
      "AntelopeJS/cloud-legacy",
    ])
      assert.equal(base(repository), "main", repository);
  });
});

describe("module-locks-refresh.yml closes the pull request or deletes its branch", () => {
  test("closes the pull request when nothing changed, and turns on no auto-merge", () => {
    const refs = JSON.stringify([{ ref: `refs/heads/${BRANCH}` }]);
    const calls = publish({ open: OPEN, state: "current", refs });
    assert.ok(
      calls.some((call) =>
        call.startsWith("gh pr close -R AntelopeJS/api 5 --delete-branch"),
      ),
    );
    assert.deepEqual(merges(calls), []);
  });

  test("deletes the branch a pull request closed unmerged left behind, once nothing changed", () => {
    const refs = JSON.stringify([{ ref: `refs/heads/${BRANCH}` }]);
    assert.deepEqual(deletes(publish({ state: "current", refs })), [
      `gh api -X DELETE repos/AntelopeJS/api/git/refs/heads/${BRANCH}`,
    ]);
  });

  test("keeps the pull request and the branch once someone else wrote the last commit, although nothing changed", () => {
    const refs = JSON.stringify([{ ref: `refs/heads/${BRANCH}` }]);
    for (const open of [OPEN, "[]"]) {
      const calls = publish({ open, state: "current", refs, tip: AMENDED });
      assert.deepEqual(
        calls.filter((call) => /^gh (pr close|api -X)/.test(call)),
        [],
        open,
      );
    }
  });

  test("leaves the branches alone when no branch of its own is left, even one whose name starts with it", () => {
    assert.deepEqual(deletes(publish({ state: "current" })), []);
    assert.deepEqual(
      deletes(
        publish({
          state: "current",
          refs: JSON.stringify([{ ref: `refs/heads/${BRANCH}-old` }]),
        }),
      ),
      [],
    );
  });
});
