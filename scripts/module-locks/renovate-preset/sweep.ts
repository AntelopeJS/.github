import assert from "node:assert/strict";
import { test } from "node:test";
import { isObject, type Json } from "../../ci-metrics/json.ts";
import { moveOf, parsePull } from "../renovate-sweep.ts";
import {
  applyPackageRules,
  checkAutoMerge,
  config,
  getPlatformPrOptions,
  getPrUpdatesTable,
} from "../helpers/renovate-engine.ts";
import {
  branchOf,
  github,
  renovateMerges,
} from "../helpers/renovate-github.ts";

const MINUTE = 60 * 1000;
/** dms#1374's head: Renovate armed GitHub's auto-merge at 23:36:51, and GitHub queued it once its checks were green. */
const ARMED_AT = "2026-11-30T23:36:51Z";
const GREEN_AT = Date.parse("2026-11-30T23:42:19Z");
/** Renovate pushed a new head at 15:59:31. */
const HEAD_END = Date.parse("2026-12-01T15:59:31Z");
/** Each merge group of the head failed its checks five to seven minutes after the queue took it; the replay removes it after five. */
const QUEUE_RUN = 5 * MINUTE;
/** The runs of Renovate that put the head back in the merge queue itself, each after the queue removed it. */
const RENOVATE_RUNS = [
  "2026-11-30T23:53:07Z",
  "2026-12-01T00:07:19Z",
  "2026-12-01T00:21:35Z",
  "2026-12-01T00:32:48Z",
  "2026-12-01T00:45:40Z",
  "2026-12-01T01:05:56Z",
  "2026-12-01T01:14:07Z",
  "2026-12-01T01:21:47Z",
  "2026-12-01T01:28:16Z",
  "2026-12-01T01:37:10Z",
  "2026-12-01T03:33:15Z",
  "2026-12-01T03:54:41Z",
  "2026-12-01T04:32:42Z",
  "2026-12-01T05:08:57Z",
  "2026-12-01T05:37:17Z",
  "2026-12-01T05:48:26Z",
  "2026-12-01T05:57:50Z",
  "2026-12-01T06:12:43Z",
  "2026-12-01T07:14:17Z",
  "2026-12-01T07:30:11Z",
  "2026-12-01T07:39:18Z",
  "2026-12-01T07:46:59Z",
  "2026-12-01T10:01:22Z",
  "2026-12-01T15:53:30Z",
].map(Date.parse);
/** The hourly Renovate sweep at minute 29, from the first hour after the queue took the head. */
const SWEEP_RUNS = Array.from(
  { length: 16 },
  (_, hour) => Date.parse("2026-12-01T00:29:00Z") + hour * 60 * MINUTE,
);

/** A search node of the sweep for the head, as GitHub's GraphQL API answers it. */
function sweepNode(armed: boolean, removals: number[]): Json {
  const last =
    removals.length === 0
      ? { __typename: "AutoMergeEnabledEvent" }
      : {
          __typename: "RemovedFromMergeQueueEvent",
          actor: { login: "github-merge-queue" },
        };
  return {
    number: 1374,
    isDraft: false,
    headRefName: "renovate/antelopejs-packages",
    baseRefName: "main",
    isCrossRepository: false,
    isInMergeQueue: github.inQueue,
    mergeable: "MERGEABLE",
    body: "🚦 **Automerge**: Enabled.",
    autoMergeRequest: armed ? { enabledAt: ARMED_AT } : null,
    repository: {
      nameWithOwner: "AntelopeJS/dms",
      isArchived: false,
      defaultBranchRef: { name: "main" },
      mergeQueue: { id: "MQ_1" },
    },
    commits: {
      nodes: [
        {
          commit: {
            oid: "b".repeat(40),
            committedDate: ARMED_AT,
            author: {
              email: "29139614+renovate[bot]@users.noreply.github.com",
            },
            statusCheckRollup: { state: "SUCCESS" },
          },
        },
      ],
    },
    removals: {
      nodes: removals.slice(-3).map((at) => ({
        createdAt: new Date(at).toISOString(),
        actor: { login: "github-merge-queue" },
      })),
    },
    timelineItems: { nodes: [last] },
  };
}

/**
 * Replays dms#1374's head from 2026-11-30 23:42 to 2026-12-01 15:59: each run of Renovate's own automerge check at the
 * times it queued the head, the sweep each hour, and the merge queue removing the head each time its merge group fails.
 * Returns the times the queue took the head.
 */
async function replayDms1374(): Promise<string[]> {
  const branch = await branchOf("AntelopeJS/dms");
  const queued: number[] = [];
  const removals: number[] = [];
  let armed = true;
  let now = GREEN_AT;
  const enter = (): void => {
    queued.push(now);
    github.inQueue = true;
  };
  const settle = (): void => {
    const leaveAt = (queued.at(-1) ?? 0) + QUEUE_RUN;
    if (!github.inQueue || leaveAt > now) return;
    removals.push(leaveAt);
    github.inQueue = false;
    armed = false;
  };
  Object.assign(github, { mergeQueue: true, inQueue: false, merge: enter });
  enter();
  const runs = [
    ...RENOVATE_RUNS.map((at) => ({ at, sweep: false })),
    ...SWEEP_RUNS.map((at) => ({ at, sweep: true })),
  ].sort((a, b) => a.at - b.at);
  for (const run of runs) {
    now = run.at;
    settle();
    if (!run.sweep)
      await checkAutoMerge(
        { number: 1374, title: "Update AntelopeJS packages" },
        branch,
      );
    const pull = run.sweep ? parsePull(sweepNode(armed, removals)) : null;
    if (pull !== null && moveOf(pull, () => false, now) === "rearm") {
      armed = true;
      enter();
    }
  }
  now = HEAD_END;
  settle();
  return queued.map((at) => new Date(at).toISOString());
}

test("the sweep reads a major npm update from the table Renovate writes in the body", async () => {
  const isMajor = async (updateType: string): Promise<boolean | undefined> => {
    const update = {
      repository: "AntelopeJS/interface-subscriptions",
      baseBranch: "main",
      manager: "npm",
      datasource: "npm",
      depName: "@antelopejs/core",
      packageName: "@antelopejs/core",
      depNameLinked: "@antelopejs/core",
      depType: "devDependencies",
      currentVersion: "1.27.1",
      displayFrom: "~1.27.1",
      displayTo: "~2.0.0",
      packageFile: "package.json",
      updateType,
    };
    const upgrade = await applyPackageRules(
      { ...config, ...update },
      "update-type-merge",
    );
    const table = getPrUpdatesTable({ ...upgrade, upgrades: [upgrade] });
    const node = sweepNode(false, []);
    assert.ok(isObject(node));
    return parsePull({ ...node, body: `${table}\n\n---\n` })?.major;
  };
  assert.equal(await isMajor("major"), true);
  assert.equal(await isMajor("minor"), false);
});

test("the merge queue takes a head once: the sweep never re-arms a head the queue removed, as replayed on AntelopeJS/dms#1374", async () => {
  assert.equal(
    getPlatformPrOptions(await branchOf("AntelopeJS/dms")).usePlatformAutomerge,
    true,
    "Renovate arms GitHub's auto-merge when it opens a pull request or pushes to it",
  );
  assert.deepEqual(await replayDms1374(), ["2026-11-30T23:42:19.000Z"]);
});

test("Renovate still merges a green update itself in a repository with neither a merge queue nor GitHub's auto-merge, and leaves it to the merge queue in antelopejs-cloud-analyse", async () => {
  assert.equal(await renovateMerges("AntelopeJS/dms-mockup-testing"), true);
  assert.equal(
    await renovateMerges("AntelopeJS/antelopejs-cloud-analyse"),
    false,
  );
});
