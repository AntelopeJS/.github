import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { problemsOf } from "./verdict.ts";
import {
  CALL,
  RENOVATE,
  required,
  verdictJob,
  workflow,
} from "./helpers/verdict.ts";

describe("a repository's conformance", () => {
  test("a ci.yml that is one ci-node.yml call conforms when its rulesets require ci / checks alone", () => {
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: workflow(CALL),
        required: required("ci / checks"),
      }),
      [],
    );
  });

  test("a job beside the ci-node.yml call needs a verdict job of the repository", () => {
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: workflow(CALL, RENOVATE),
        required: required("verdict"),
      }),
      [
        "ci.yml is not a single ci-node.yml call (jobs ci, renovate-sync) and has no verdict job",
      ],
    );
  });

  test("a verdict job conforms when it needs every other job and runs with if: ${{ !cancelled() }}", () => {
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: workflow(CALL, RENOVATE, verdictJob("[ci, renovate-sync]")),
        required: required("verdict"),
      }),
      [],
    );
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: workflow(
          CALL,
          RENOVATE,
          verdictJob("[ci, renovate-sync]", "'!cancelled()'"),
        ),
        required: required("verdict"),
      }),
      [],
    );
  });

  test("a verdict job names each job it does not need", () => {
    assert.deepEqual(
      problemsOf({
        name: "x",
        workflow: workflow(CALL, RENOVATE, verdictJob("ci")),
        required: required("verdict"),
      }),
      ["its verdict job does not need renovate-sync"],
    );
  });

  test("a verdict job that a failed job would skip is reported", () => {
    for (const condition of [
      "${{ success() }}",
      "${{ !cancelled() && github.event_name == 'merge_group' }}",
      "github.event_name != 'push'",
    ]) {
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
          "its verdict job does not run with if: ${{ !cancelled() }}, so a failed job skips it and the skipped check passes",
        ],
        condition,
      );
    }
  });
});
