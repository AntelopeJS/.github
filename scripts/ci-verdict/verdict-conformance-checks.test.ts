import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { jobsOf, problemsOf, verdictOf } from "./verdict.ts";
import {
  CALL,
  RENOVATE,
  documentedCallers,
  legacy,
  required,
  sharedVerdictJob,
  verdictJob,
  workflow,
} from "./helpers/verdict.ts";

describe("a repository's conformance, by the jobs it names", () => {
  test("a verdict job that runs in a cancelled run is reported, since it waits for a runner only to fail", () => {
    for (const condition of ["${{ always() }}", "always()"]) {
      assert.deepEqual(
        problemsOf({
          name: "x",
          workflow: workflow(
            CALL,
            RENOVATE,
            verdictJob("[ci, renovate-sync]", condition),
          ),
          required: required("verdict"),
        }),
        [
          "its verdict job runs with if: always(), so a cancelled run still waits for a runner to fail it; use if: ${{ !cancelled() }}",
        ],
        condition,
      );
    }
  });

  test("each required check other than the verdict is named, and a verdict no ruleset requires is reported", () => {
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: workflow(CALL),
        required: required("ci / verdict", "hub-build"),
      }),
      [
        `the ruleset "R" (1) requires ci / verdict, not ci / checks`,
        `the ruleset "R" (1) requires hub-build, not ci / checks`,
        "no ruleset requires ci / checks",
      ],
    );
  });

  test("a verdict job that calls ci-verdict.yml reports verdict / verdict, which the rulesets must require", () => {
    const calling = workflow(
      CALL,
      RENOVATE,
      sharedVerdictJob("[ci, renovate-sync]"),
    );
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: calling,
        required: required("verdict / verdict"),
      }),
      [],
    );
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: calling,
        required: required("verdict"),
      }),
      [
        `the ruleset "R" (1) requires verdict, not verdict / verdict`,
        "no ruleset requires verdict / verdict",
      ],
    );
  });

  test("a verdict job that calls ci-verdict.yml must forward ${{ toJSON(needs) }}", () => {
    for (const forwarded of ["${{ toJSON(needs.ci) }}", "[]", "${{ needs }}"]) {
      assert.deepEqual(
        problemsOf({
          name: "x",
          workflow: workflow(
            CALL,
            RENOVATE,
            sharedVerdictJob("[ci, renovate-sync]", forwarded),
          ),
          required: required("verdict / verdict"),
        }),
        [
          "its verdict job does not forward with: needs: ${{ toJSON(needs) }}, so ci-verdict.yml cannot read the results of the jobs it gates",
        ],
        forwarded,
      );
    }
  });

  test("the inline verdict job of a caller still conforms while repositories migrate", () => {
    assert.equal(verdictOf(jobsOf(legacy)).check, "verdict");
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: workflow(CALL, RENOVATE, verdictJob("[ci, renovate-sync]")),
        required: required("verdict"),
      }),
      [],
    );
  });

  test("each caller example of the README and CONTRIBUTING.md conforms, and runs in the merge queue of main", () => {
    const callers = documentedCallers();
    assert.ok(callers.length >= 3);
    for (const caller of callers) {
      assert.deepEqual(verdictOf(jobsOf(caller)), {
        check: "verdict / verdict",
        problems: [],
      });
      assert.match(caller, /^ {2}merge_group:$/m);
      assert.match(
        caller,
        /^ {2}push:\n {4}branches:(?: \[main\]|\n {6}- main)$/m,
      );
    }
  });
});

describe("a repository's conformance, by the checks its rulesets require", () => {
  test("a required check of a job the verdict needs conforms, and one that no such job reports is named", () => {
    const build = "  hub-build:\n    runs-on: ubuntu-latest\n";
    const problemsRequiring = (needs: string, ...contexts: string[]) =>
      problemsOf({
        name: "x",
        workflow: workflow(CALL, RENOVATE, build, sharedVerdictJob(needs)),
        required: required(...contexts),
      });
    const all = "[ci, renovate-sync, hub-build]";
    assert.deepEqual(
      problemsRequiring(all, "ci / checks", "hub-build", "verdict / verdict"),
      [],
    );
    assert.deepEqual(problemsRequiring(all, "ci / checks"), [
      "no ruleset requires verdict / verdict",
    ]);
    assert.deepEqual(
      problemsRequiring(
        all,
        "ci",
        "ci / verdict",
        "renovate-sync",
        "verdict / verdict",
      ),
      ["ci", "ci / verdict", "renovate-sync"].map(
        (context) =>
          `the ruleset "R" (1) requires ${context}, not verdict / verdict`,
      ),
    );
    assert.deepEqual(
      problemsRequiring(
        "[ci, renovate-sync]",
        "hub-build",
        "verdict / verdict",
      ),
      [
        "its verdict job does not need hub-build",
        `the ruleset "R" (1) requires hub-build, not verdict / verdict`,
      ],
    );
  });
});
