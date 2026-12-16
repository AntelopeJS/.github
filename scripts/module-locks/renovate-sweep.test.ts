import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { EJECTED_LABEL, isEjected, moveOf } from "./renovate-sweep.ts";
import {
  BODY,
  CLOSED,
  HEAD_AT,
  HOUR,
  NOW,
  QUEUE_FAILURE,
  QUEUE_REMOVAL,
  QUEUE_REMOVED,
  RENOVATE_REBUILD,
  behind,
  current,
  pull,
} from "./helpers/renovate-sweep.ts";

describe("renovate-sweep re-arming", () => {
  test("re-arms auto-merge on a green pull request the merge queue removed", () => {
    assert.equal(moveOf(pull(), current, NOW), "rearm");
  });

  test("re-arms auto-merge that closing the pull request turned off, as on AntelopeJS/brevo-private#64", () => {
    assert.equal(
      moveOf(pull({ last: CLOSED, removals: [] }), current, NOW),
      "rearm",
    );
  });

  test("arms auto-merge on a pull request Renovate opened before the preset merged every update, as AntelopeJS/mysql#148", () => {
    assert.equal(
      moveOf(pull({ last: null, removals: [] }), current, NOW),
      "rearm",
    );
  });

  test("leaves a green pull request alone when a person turned auto-merge off or Renovate does not automerge it", () => {
    assert.equal(
      moveOf(
        pull({
          autoMerge: true,
          last: { type: "AutoMergeEnabledEvent", by: "renovate" },
        }),
        current,
        NOW,
      ),
      "none",
    );
    assert.equal(
      moveOf(
        pull({ last: { type: "AutoMergeDisabledEvent", by: "antony" } }),
        current,
        NOW,
      ),
      "none",
      "someone turned auto-merge off",
    );
    assert.equal(
      moveOf(pull({ last: { ...QUEUE_REMOVED, by: "antony" } }), current, NOW),
      "none",
      "someone dequeued it",
    );
    assert.equal(
      moveOf(
        pull({
          inQueue: true,
          last: { type: "AddedToMergeQueueEvent", by: "renovate" },
        }),
        current,
        NOW,
      ),
      "none",
    );
    const manual = BODY.replace(
      "🚦 **Automerge**: Enabled.",
      "🚦 **Automerge**: Disabled by config. Please merge this manually once you are satisfied.",
    );
    assert.equal(
      moveOf(pull({ body: manual, last: null, removals: [] }), current, NOW),
      "none",
      "never armed, and Renovate does not automerge it",
    );
  });

  test("re-arms what was armed before even when the body no longer says Renovate automerges it, as an agent rewrote AntelopeJS/dms-mailing#264", () => {
    const rewritten = "An agent's summary of the update.";
    for (const last of [QUEUE_REMOVED, CLOSED])
      assert.equal(
        moveOf(pull({ body: rewritten, last, removals: [] }), current, NOW),
        "rearm",
        last.type,
      );
    assert.equal(
      moveOf(pull({ body: rewritten, last: null, removals: [] }), current, NOW),
      "none",
      "never armed",
    );
  });

  test("never arms a pull request whose timeline GitHub did not answer", () => {
    assert.equal(
      moveOf(pull({ unreadTimeline: true, removals: [] }), current, NOW),
      "none",
    );
  });
});

describe("renovate-sweep ejected heads", () => {
  test("leaves a green head the merge queue removed out of the queue, and marks it ejected until a new commit lands", () => {
    const earlier = "2026-11-20T11:37:34Z";
    const ejected = pull({ removals: [QUEUE_REMOVAL] });
    assert.equal(moveOf(ejected, current, NOW), "none");
    assert.equal(isEjected(ejected), true);
    assert.equal(
      isEjected(pull({ removals: [earlier, earlier, QUEUE_REMOVAL] })),
      true,
    );
    const rebuilt = pull({ removals: [earlier, earlier] });
    assert.equal(
      moveOf(rebuilt, current, NOW),
      "rearm",
      "the earlier removals were of an older head",
    );
    assert.equal(
      isEjected(rebuilt),
      false,
      "a new commit landed after the removals",
    );
    assert.equal(
      isEjected(pull({ repo: "AntelopeJS/cloud", removals: [QUEUE_REMOVAL] })),
      false,
      "the sweep leaves held repositories alone",
    );
  });

  test("asks Renovate to rebase a green head the merge queue removed once its base moved and the head is a day old, as AntelopeJS/interface-stripe#75 waited after its sibling #76 merged ahead of it", () => {
    const ejected = pull({ removals: [QUEUE_REMOVAL] });
    assert.equal(moveOf(ejected, behind, NOW), "rebase");
    assert.equal(
      moveOf(ejected, behind, Date.parse(HEAD_AT) + 23 * HOUR),
      "none",
      "each rebase builds a new head, so the next one waits a day",
    );
  });

  test("reads the ejected label, and counts only the merge queue's removals", () => {
    assert.equal(pull().labelled, false);
    assert.equal(
      pull({ labels: ["dependencies", EJECTED_LABEL] }).labelled,
      true,
    );
    assert.equal(
      pull({ removals: [QUEUE_REMOVAL], removedBy: "antony" }).headRemovals,
      0,
      "a person dequeued it",
    );
  });

  test("never arms auto-merge where it would not land through a merge queue or on a held repository", () => {
    assert.equal(moveOf(pull({ mergeQueue: false }), current, NOW), "none");
    assert.equal(
      moveOf(pull({ repo: "AntelopeJS/cloud" }), current, NOW),
      "none",
    );
    assert.equal(
      moveOf(
        pull({ repo: "AntelopeJS/k8s-gitops-infra", base: "develop" }),
        current,
        NOW,
      ),
      "none",
    );
    assert.equal(
      moveOf(pull({ mergeable: "CONFLICTING" }), current, NOW),
      "none",
    );
    assert.equal(moveOf(pull({ draft: true }), current, NOW), "none");
  });

  test("re-arms a green cloud pull request on develop, whose merge queue merges its Renovate updates, and none on main", () => {
    assert.equal(
      moveOf(pull({ repo: "AntelopeJS/cloud", base: "develop" }), current, NOW),
      "rearm",
    );
    assert.equal(
      moveOf(pull({ repo: "AntelopeJS/cloud", base: "main" }), current, NOW),
      "none",
    );
  });
});

/**
 * Replays AntelopeJS/api#203 from its removal on 2026-12-10 over `hours` hourly sweeps, with each head's base `base`: on
 * each move Renovate builds a new head, GitHub queues it, and the queue removes it. Returns when each new head was built.
 */
function replayApi203(base: () => boolean, hours: number): string[] {
  let builtAt = Date.parse("2026-12-10T01:41:32Z");
  let removedAt = Date.parse("2026-12-10T01:43:40Z");
  const queued: string[] = [];
  for (let hour = 2; hour < 2 + hours; hour++) {
    const now = Date.UTC(2026, 11, 10, hour, 29);
    const scene = pull({
      builtAt: new Date(builtAt).toISOString(),
      removals: [new Date(removedAt).toISOString()],
    });
    if (moveOf(scene, base, now) === "none") continue;
    builtAt = now + RENOVATE_REBUILD;
    removedAt = builtAt + QUEUE_FAILURE;
    queued.push(new Date(builtAt).toISOString());
  }
  return queued;
}

test("the merge queue takes an ejected head once: the sweep neither re-arms it nor has Renovate rebuild it on the same base, as replayed on AntelopeJS/api#203", () => {
  assert.deepEqual(replayApi203(current, 22), []);
});

test("the sweep has Renovate rebuild a head the queue keeps removing at most once a day, however often its base moves", () => {
  assert.deepEqual(replayApi203(behind, 72), [
    "2026-12-11T02:31:00.000Z",
    "2026-12-12T03:31:00.000Z",
  ]);
});
