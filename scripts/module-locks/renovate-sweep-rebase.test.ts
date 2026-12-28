import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { moveOf, parsePull, tickRebase } from "./renovate-sweep.ts";
import {
  BODY,
  HEAD_AT,
  HOUR,
  NOW,
  QUEUE_REMOVED,
  RENOVATE,
  behind,
  current,
  node,
  pull,
} from "./helpers/renovate-sweep.ts";

describe("renovate-sweep rebase requests", () => {
  test("asks Renovate to rebase a red pull request once its base moved past its head", () => {
    assert.equal(
      moveOf(
        pull({
          rollup: "FAILURE",
          autoMerge: true,
          last: { type: "AutoMergeEnabledEvent", by: "renovate" },
        }),
        behind,
        NOW,
      ),
      "rebase",
    );
    assert.equal(
      moveOf(pull({ rollup: "ERROR", last: QUEUE_REMOVED }), behind, NOW),
      "rebase",
    );
  });

  test("asks at most once per base commit: not while the head holds the base, nor while the request is pending", () => {
    assert.equal(moveOf(pull({ rollup: "FAILURE" }), current, NOW), "none");
    const asked = pull({ rollup: "FAILURE", body: tickRebase(BODY) });
    assert.equal(asked.rebaseBox, "ticked");
    assert.equal(moveOf(asked, behind, NOW), "none");
  });

  test("never asks Renovate to rebase a major update, which stays red until someone migrates it", () => {
    const major = BODY.replace(
      "Update rimraf.",
      "| Package | Type | Update | Change |\n|---|---|---|---|\n| [rimraf](https://redirect.github.com/isaacs/rimraf) | devDependencies | major | `^6.1.3` → `^7.0.0` |",
    );
    assert.equal(pull({ body: major }).major, true);
    assert.equal(
      moveOf(pull({ rollup: "FAILURE", body: major }), behind, NOW),
      "none",
    );
    const minor = major.replace("| major |", "| minor |");
    assert.equal(
      moveOf(pull({ rollup: "FAILURE", body: minor }), behind, NOW),
      "rebase",
    );
    const notes = `${minor}\n### Release Notes\n\n| Change | Kind |\n|---|---|\n| drop Node 18 | major |\n`;
    assert.equal(
      pull({ body: notes }).major,
      false,
      "a release note table below the updates table names no update",
    );
  });

  test("asks Renovate to rebase a red pull request at most once a day, since each rebase builds a new head", () => {
    const built = Date.parse(HEAD_AT);
    assert.equal(
      moveOf(pull({ rollup: "FAILURE" }), behind, built + 23 * HOUR),
      "none",
    );
    assert.equal(
      moveOf(pull({ rollup: "FAILURE" }), behind, built + 24 * HOUR),
      "rebase",
    );
  });
});

describe("renovate-sweep rebase requests and what they would drop", () => {
  test("never asks for a rebase that would drop someone's commit on the Renovate branch", () => {
    assert.equal(
      moveOf(
        pull({ rollup: "FAILURE", author: "dev@example.com" }),
        behind,
        NOW,
      ),
      "none",
    );
    const noted = `${BODY}\n🔕 Renovate will not automatically rebase this PR, because it does not recognize the last commit author.\n`;
    assert.equal(
      moveOf(pull({ rollup: "FAILURE", body: noted }), behind, NOW),
      "none",
    );
    assert.equal(
      moveOf(
        pull({
          rollup: "FAILURE",
          author: "41898282+github-actions[bot]@users.noreply.github.com",
        }),
        behind,
        NOW,
      ),
      "rebase",
    );
  });

  test("never asks for a rebase that would drop someone's commit under a bot's", () => {
    const sync = "41898282+github-actions[bot]@users.noreply.github.com";
    const moveWith = (...authors: string[]) =>
      moveOf(pull({ rollup: "FAILURE", author: sync, authors }), behind, NOW);
    assert.equal(moveWith(RENOVATE, "dev@example.com", sync), "none");
    assert.equal(moveWith(RENOVATE, sync, sync), "rebase");
  });

  test("never asks for a rebase that would drop what someone amended into a bot's commit", () => {
    const amended = { rollup: "FAILURE", committer: "dev@example.com" };
    assert.equal(moveOf(pull(amended), behind, NOW), "none");
  });

  test("asks Renovate to rebase a green pull request that conflicts with its base before the queue took it", () => {
    const sync = "41898282+github-actions[bot]@users.noreply.github.com";
    const conflicting = {
      mergeable: "CONFLICTING",
      autoMerge: true,
      last: { type: "AutoMergeEnabledEvent", by: "renovate" },
      author: sync,
      authors: [RENOVATE, sync],
    };
    assert.equal(moveOf(pull(conflicting), behind, NOW), "rebase");
    assert.equal(
      moveOf(pull(conflicting), behind, Date.parse(HEAD_AT) + HOUR),
      "none",
    );
    assert.equal(
      moveOf(
        pull({ ...conflicting, authors: [RENOVATE, "dev@example.com", sync] }),
        behind,
        NOW,
      ),
      "none",
    );
  });

  test("reads the base only for a red or ejected pull request with an unticked rebase checkbox", () => {
    let reads = 0;
    const counted = () => {
      reads++;
      return true;
    };
    moveOf(pull(), counted, NOW);
    moveOf(pull({ rollup: "PENDING" }), counted, NOW);
    moveOf(pull({ rollup: null }), counted, NOW);
    moveOf(pull({ rollup: "FAILURE", body: "no checkbox" }), counted, NOW);
    assert.equal(reads, 0);
  });

  test("ticks only Renovate's rebase checkbox", () => {
    const ticked = tickRebase(`${BODY} - [ ] <!-- other -->\n`);
    assert.match(ticked, / - \[x\] <!-- rebase-check -->If you want/);
    assert.match(ticked, / - \[ \] <!-- other -->/);
  });

  test("parses only pull requests from a renovate/ branch of their own repository", () => {
    assert.equal(parsePull(node({ head: "feat/x" })), null);
    assert.equal(parsePull(node({ fork: true })), null);
  });
});
