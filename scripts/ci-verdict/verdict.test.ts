import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { SHARED_CI_VERDICT_JOB, jobsOf } from "./verdict.ts";
import { ciNode, results, runScript, stepRun } from "./helpers/verdict.ts";

describe("the verdict of ci-node.yml", () => {
  test("is the check checks, which its gate job reports, and it has no second reporting job", () => {
    assert.equal(
      SHARED_CI_VERDICT_JOB,
      "checks",
      "the check every ruleset requires is ci / checks",
    );
    assert.ok(
      !jobsOf(ciNode).some((job) => job.id === "verdict"),
      "no second reporting job: each is a queue hop on the pool",
    );
  });

  const run = stepRun(
    ciNode,
    "gate",
    "Fail when a job failed, was cancelled or did not run",
  );
  test("its failing step names each job that failed or was cancelled, then the tier and the node and Stress results", () => {
    assert.deepEqual(
      runScript(
        run,
        results({
          windows: "skipped",
          shards: "skipped",
          node: "failure",
          stress: "skipped",
        }),
      ),
      {
        status: 1,
        stdout:
          "node: failure\n::error::Tier fast: node failure, stress skipped.\n",
      },
    );
    assert.deepEqual(
      runScript(
        run,
        results(
          {
            windows: "success",
            shards: "skipped",
            node: "success",
            stress: "cancelled",
          },
          "nightly",
        ),
      ),
      {
        status: 1,
        stdout:
          "stress: cancelled\n::error::Tier nightly: node success, stress cancelled.\n",
      },
    );
    assert.deepEqual(
      runScript(
        run,
        results({
          windows: "skipped",
          shards: "skipped",
          node: "skipped",
          stress: "skipped",
        }),
      ),
      {
        status: 1,
        stdout: "::error::Tier fast: node skipped, stress skipped.\n",
      },
    );
  });
});
