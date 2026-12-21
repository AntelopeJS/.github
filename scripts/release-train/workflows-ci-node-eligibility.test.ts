import { gateNeeds } from "./helpers/ci-node-gate.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import type { JsonObject } from "./json.ts";
import {
  evaluate,
  interpolate,
  root,
  runStep,
  stepOf,
} from "./workflows-helpers.ts";
import { ciNode, jobText } from "./workflows-ci-node-legs.ts";
import {
  fakes,
  monday,
  pickStep,
  sunday,
} from "./helpers/ci-node-eligibility.ts";
import { cases, expectedPlan, workflowPlan } from "./helpers/ci-node-plan.ts";

describe("ci-node.yml eligibility and Windows legs", () => {
  test("Windows legs join the matrix only for a repository the API reports public, in the Sunday and dispatched nightly tier and, with windows-merge-queue, in the merge queue and manual runs; Stress runs in the Sunday and dispatched nightly tier", () => {
    assert.doesNotMatch(
      /^ {8}os: (.*)$/m.exec(jobText("node"))?.[1] ?? "",
      /github\.event\.repository/,
      "a schedule payload carries no repository",
    );
    for (const run of cases) {
      assert.deepEqual(
        workflowPlan(run),
        expectedPlan(run),
        `${run.visibility} ${run.event} day ${run.weekday} ${JSON.stringify(run.inputs)}`,
      );
    }
  });
  test("the eligibility job reads the visibility only when Windows may run, from the payload, else with one API call, and fails on a failed read", () => {
    const run = (
      weekday: number,
      event: string,
      visibility: string,
      payload = "",
    ) => {
      const { env, log } = fakes(weekday);
      writeFileSync(log, "");
      return {
        ...runStep(ciNode, pickStep, root, {
          ...env,
          FAKE_VISIBILITY: visibility,
          EVENT: event,
          WINDOWS: "true",
          PAYLOAD_VISIBILITY: payload,
        }),
        calls: readText(log),
      };
    };
    const read = "api repos/AntelopeJS/x --jq .visibility\n";
    for (const visibility of ["public", "private"]) {
      const result = run(sunday, "schedule", visibility);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(
        result.outputs,
        `windows=${visibility === "public"}\nstress=true\n`,
      );
      assert.equal(
        result.calls,
        read,
        "a schedule payload carries no repository",
      );
    }
    const weeknight = run(monday, "schedule", "public");
    assert.equal(weeknight.outputs, "windows=false\nstress=false\n");
    assert.equal(
      weeknight.calls,
      "",
      "a weeknight runs no Windows leg, so no job needs the visibility",
    );
    const queued = run(monday, "merge_group", "", "public");
    assert.equal(queued.outputs, "windows=true\nstress=true\n");
    assert.equal(
      queued.calls,
      "",
      "a payload that carries the visibility needs no API call",
    );
    const failed = run(sunday, "schedule", "");
    assert.notEqual(
      failed.status,
      0,
      "a failed read must not drop the Windows legs",
    );
    assert.equal(failed.outputs, "");
  });
  test("a failed eligibility job fails the run instead of dropping the Windows legs", () => {
    assert.match(
      jobText("node"),
      /^ {4}needs: \[eligibility, shards\]\n {4}if: \$\{\{ !cancelled\(\) && needs\.eligibility\.result != 'failure' && needs\.shards\.result != 'failure' \}\}$/m,
    );
    assert.match(jobText("gate"), gateNeeds);
  });
});

describe("ci-node.yml cancelled runs", () => {
  test("a newer run of the same pull request cancels the older run whole, and any cancelled run's checks end cancelled instead of failing", () => {
    const [, group = "", cancel = ""] =
      /^concurrency:\n {2}group: (.*)\n {2}cancel-in-progress: (.*)$/m.exec(
        ciNode,
      ) ?? [];
    assert.doesNotMatch(
      jobText("node"),
      /concurrency:/,
      "a leg holds no group of its own, so a newer run cancels the older run whole",
    );
    const pullRequest = (number: number | undefined): JsonObject =>
      number === undefined ? {} : { number };
    const github = (event_name: string, run_id: number, number?: number) => ({
      event_name,
      run_id,
      workflow: "ci",
      event: { pull_request: pullRequest(number) },
    });
    const concurrency = (scope: JsonObject) => ({
      group: interpolate(group, { github: scope }),
      cancel: evaluate(cancel, { github: scope }),
    });
    assert.deepEqual(concurrency(github("pull_request", 2, 45)), {
      group: concurrency(github("pull_request", 1, 45)).group,
      cancel: true,
    });
    for (const event of [
      "push",
      "merge_group",
      "schedule",
      "workflow_dispatch",
    ]) {
      assert.deepEqual(
        concurrency(github(event, 1)),
        { group: "ci-node-ci-1", cancel: false },
        event,
      );
      assert.notEqual(
        concurrency(github(event, 2)).group,
        concurrency(github(event, 1)).group,
        event,
      );
    }

    const gate = /^ {4}if: (.*)$/m.exec(jobText("gate"))?.[1] ?? "";
    const fail =
      /^ {8}if: (.*)$/m.exec(
        stepOf(ciNode, "Fail when a job failed, was cancelled or did not run"),
      )?.[1] ?? "";
    const checks = (
      event: string,
      runCancelled: boolean,
      node: string,
    ): string => {
      const results = {
        eligibility: "skipped",
        shards: "skipped",
        node,
        stress: "skipped",
        formal: "skipped",
        "e2e-suite": "skipped",
        e2e: "skipped",
        "e2e-report": "skipped",
      };
      const status = (expression: string): string =>
        expression
          .replace(/\bcancelled\(\)/g, String(runCancelled))
          .replaceAll("needs.*.result", JSON.stringify(Object.values(results)));
      const needs = Object.fromEntries(
        Object.entries(results).map(([job, result]) => [
          job,
          { result, outputs: { tier: "fast" } },
        ]),
      );
      if (evaluate(status(gate), { github: { event_name: event } }) !== true)
        return "cancelled";
      return evaluate(status(fail), { needs }) === true ? "failure" : "success";
    };
    assert.equal(
      checks("pull_request", true, "cancelled"),
      "cancelled",
      "a newer run superseded this one",
    );
    assert.equal(checks("pull_request", false, "success"), "success");
    assert.equal(checks("pull_request", false, "failure"), "failure");
    assert.equal(
      checks("pull_request", false, "cancelled"),
      "failure",
      "a leg that timed out is cancelled in a run that was not",
    );
    for (const event of [
      "push",
      "merge_group",
      "schedule",
      "workflow_dispatch",
    ]) {
      assert.equal(
        checks(event, true, "cancelled"),
        "cancelled",
        `${event}: a cancelled run takes no runner for its checks`,
      );
      assert.equal(checks(event, false, "failure"), "failure", event);
      assert.equal(
        checks(event, false, "cancelled"),
        "failure",
        `${event}: a leg that timed out is cancelled in a run that was not`,
      );
    }
  });
});
