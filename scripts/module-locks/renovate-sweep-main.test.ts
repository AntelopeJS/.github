import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { EJECTED_LABEL } from "./renovate-sweep.ts";
import { BODY, CLOSED, QUEUE_REMOVAL, node } from "./helpers/renovate-sweep.ts";
import {
  answer,
  hiddenRollup,
  page,
  sweep,
} from "./helpers/renovate-sweep-main.ts";

describe("renovate-sweep-main.ts", () => {
  test("reads a search page larger than 1 MiB, as GitHub answered for 50 pull requests on 2026-11-28", () => {
    const run = sweep(
      page(node({ body: `${BODY}${"x".repeat(2 * 1024 * 1024)}` })),
    );
    assert.equal(
      run.stdout,
      "- AntelopeJS/brevo-private#49: re-arm auto-merge (green, removed from the merge queue)\n",
    );
    assert.equal(run.status, 0);
  });

  test("names what turned auto-merge off on each pull request it re-arms", () => {
    const run = sweep(
      page(
        node({ repo: "AntelopeJS/mysql", last: null, removals: [] }),
        node({ last: CLOSED, removals: [] }),
      ),
    );
    assert.equal(
      run.stdout,
      "- AntelopeJS/mysql#49: re-arm auto-merge (green, auto-merge never armed)\n- AntelopeJS/brevo-private#49: re-arm auto-merge (green, auto-merge dropped when it was closed)\n",
    );
    assert.equal(run.status, 0);
  });

  test("labels a pull request whose head the merge queue removed, and drops the label once a new commit landed", () => {
    const ejected = node({
      repo: "AntelopeJS/mongodb",
      removals: [QUEUE_REMOVAL],
    });
    const rebuilt = node({ labels: [EJECTED_LABEL], removals: [] });
    const run = sweep(page(ejected, rebuilt));
    assert.equal(
      run.stdout,
      "- AntelopeJS/mongodb#49: label merge-queue-ejected (the merge queue removed aaaaaaa)\n" +
        "- AntelopeJS/brevo-private#49: re-arm auto-merge (green, removed from the merge queue)\n" +
        "- AntelopeJS/brevo-private#49: drop merge-queue-ejected (new head aaaaaaa)\n",
    );
    assert.deepEqual(sweep(page(ejected, rebuilt), true).calls, [
      "gh api graphql",
      "gh api repos/AntelopeJS/mongodb/compare/main...aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "gh label create",
      "gh pr edit",
      "gh pr merge",
      "gh pr edit",
    ]);
    assert.equal(
      sweep(
        page(
          node({
            repo: "AntelopeJS/mongodb",
            labels: [EJECTED_LABEL],
            removals: [QUEUE_REMOVAL],
          }),
        ),
      ).stdout,
      "",
      "the label is already there",
    );
  });

  test("asks Renovate to rebase an ejected pull request whose base moved, and keeps its label until the new head lands", () => {
    const ejected = node({
      repo: "AntelopeJS/interface-stripe",
      labels: [EJECTED_LABEL],
      removals: [QUEUE_REMOVAL],
    });
    assert.equal(
      sweep(page(ejected)).stdout,
      "- AntelopeJS/interface-stripe#49: ask Renovate to rebase (removed from the merge queue, behind main)\n",
    );
    assert.deepEqual(sweep(page(ejected), true).calls, [
      "gh api graphql",
      "gh api repos/AntelopeJS/interface-stripe/compare/main...aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "gh pr view",
    ]);
  });

  test("says that a pull request it has rebased conflicts with its base", () => {
    const conflicting = node({
      repo: "AntelopeJS/interface-stripe",
      mergeable: "CONFLICTING",
    });
    assert.equal(
      sweep(page(conflicting)).stdout,
      "- AntelopeJS/interface-stripe#49: ask Renovate to rebase (in conflict, behind main)\n",
    );
  });

  test("retries an answer that is not JSON, then reports its first line", () => {
    const run = sweep("<!DOCTYPE html>\n<html><body>Unicorn!</body></html>\n");
    assert.equal(
      run.stdout,
      "::error::gh api graphql answered no JSON 3 times; the last answer: <!DOCTYPE html>\n",
    );
    assert.equal(
      run.calls.filter((call) => call === "gh api graphql").length,
      3,
    );
    assert.equal(run.status, 1);
  });

  test("moves the other pull requests when one cannot be read, and exits nonzero at the end", () => {
    const run = sweep(
      page(node({ repo: "AntelopeJS/api", rollup: "FAILURE" }), node()),
    );
    assert.equal(
      run.stdout,
      "::error::AntelopeJS/api#49: Command failed: gh api repos/AntelopeJS/api/compare/main...aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n" +
        "- AntelopeJS/brevo-private#49: re-arm auto-merge (green, removed from the merge queue)\n",
    );
    assert.equal(run.status, 1);
  });
});

describe("renovate-sweep-main.ts errors", () => {
  test("reports the first line of a base comparison that is not JSON", () => {
    const run = sweep(
      page(node({ repo: "AntelopeJS/web", rollup: "FAILURE" })),
    );
    assert.equal(
      run.stdout,
      "::error::AntelopeJS/web#49: gh api compare answered no JSON: <!DOCTYPE html>\n",
    );
    assert.equal(run.status, 1);
  });

  test("names GitHub's error when the search answers no result", () => {
    const run = sweep(
      JSON.stringify({
        data: null,
        errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }],
      }),
    );
    assert.equal(
      run.stdout,
      "::error::The pull request search answered no search result: ?: API rate limit exceeded\n",
    );
    assert.equal(run.status, 1);
  });

  test("warns of each pull request whose checks the token may not read, moves the others, and still succeeds", () => {
    const run = sweep(
      answer(
        [node({ repo: "AntelopeJS/dms-saas", rollup: null }), node()],
        [hiddenRollup(0)],
      ),
    );
    assert.equal(
      run.stdout,
      "::warning::AntelopeJS/dms-saas#49: search.nodes.0.commits.nodes.0.commit.statusCheckRollup: Resource not accessible by integration\n" +
        "- AntelopeJS/brevo-private#49: re-arm auto-merge (green, removed from the merge queue)\n" +
        "1 pull request could not be read: the release app needs Checks and Commit statuses read access\n",
    );
    assert.equal(run.status, 0);
  });

  test("leaves out a pull request of a held repository before its checks are judged", () => {
    const run = sweep(
      answer(
        [node({ repo: "AntelopeJS/cloud", rollup: null })],
        [hiddenRollup(0)],
      ),
    );
    assert.equal(run.stdout, "");
    assert.equal(run.status, 0);
  });

  test("reports an error on a pull request into cloud's develop, which the sweep acts on", () => {
    const run = sweep(
      answer(
        [node({ repo: "AntelopeJS/cloud", base: "develop", rollup: null })],
        [hiddenRollup(0, "INTERNAL")],
      ),
    );
    assert.equal(
      run.stdout,
      "::warning::AntelopeJS/cloud#49: search.nodes.0.commits.nodes.0.commit.statusCheckRollup: Resource not accessible by integration\n",
    );
    assert.equal(run.status, 1);
  });

  test("still fails when the check rollup failed for another reason than the token's access", () => {
    const run = sweep(
      answer(
        [node({ repo: "AntelopeJS/dms-saas", rollup: null })],
        [hiddenRollup(0, "INTERNAL")],
      ),
    );
    assert.equal(
      run.stdout,
      "::warning::AntelopeJS/dms-saas#49: search.nodes.0.commits.nodes.0.commit.statusCheckRollup: Resource not accessible by integration\n",
    );
    assert.equal(run.status, 1);
  });

  test("still fails on an error other than unreadable checks", () => {
    const run = sweep(
      answer([node()], [{ type: "INTERNAL", message: "Something went wrong" }]),
    );
    assert.equal(
      run.stdout,
      "::warning::?: Something went wrong\n- AntelopeJS/brevo-private#49: re-arm auto-merge (green, removed from the merge queue)\n",
    );
    assert.equal(run.status, 1);
  });
});
