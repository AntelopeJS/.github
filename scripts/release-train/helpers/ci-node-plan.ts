import { fakes, monday, pickStep, sunday } from "./ci-node-eligibility.ts";
import assert from "node:assert/strict";
import { evaluate, root, runStep, stepOf } from "../workflows-helpers.ts";
import type { Evaluated } from "../workflows-helpers.ts";
import { ciNode, jobText } from "../workflows-ci-node-legs.ts";

export type Caller = {
  windows: boolean;
  "windows-merge-queue": boolean;
  "windows-pull-requests": boolean;
  nightly: boolean;
};
export interface Case {
  visibility: string;
  event: string;
  weekday: number;
  inputs: Caller;
}
export interface Plan {
  os: Evaluated;
  stress: boolean;
  checks: boolean;
}
export const callers: Caller[] = [
  [true, false, false, false],
  [true, true, false, false],
  [true, false, true, false],
  [true, true, true, false],
  [true, false, false, true],
  [false, true, false, false],
  [false, false, false, true],
  [false, false, false, false],
].map(
  ([
    windows = false,
    queue = false,
    pullRequests = false,
    nightly = false,
  ]) => ({
    windows,
    "windows-merge-queue": queue,
    "windows-pull-requests": pullRequests,
    nightly,
  }),
);
export const cases: Case[] = ["public", "private", "internal"].flatMap(
  (visibility) =>
    [
      "schedule",
      "merge_group",
      "workflow_dispatch",
      "pull_request",
      "push",
    ].flatMap((event) =>
      [monday, sunday].flatMap((weekday) =>
        callers.map((inputs) => ({ visibility, event, weekday, inputs })),
      ),
    ),
);

export const expectedPlan = ({
  visibility,
  event,
  weekday,
  inputs,
}: Case): Plan => {
  const manual = event === "merge_group" || event === "workflow_dispatch";
  const weekly =
    (event === "schedule" && weekday === sunday) ||
    (event === "workflow_dispatch" && inputs.nightly);
  const windowsLegs =
    inputs.windows &&
    (weekly ||
      (manual &&
        (inputs["windows-merge-queue"] || inputs["windows-pull-requests"])));
  return {
    os:
      visibility === "public" && windowsLegs
        ? ["ubuntu-latest", "windows-latest"]
        : ["ubuntu-latest"],
    stress: weekly,
    checks: true,
  };
};

export const workflowPlan = ({
  visibility,
  event,
  weekday,
  inputs,
}: Case): Plan => {
  const gate = /^ {4}if: (.*)$/m.exec(jobText("eligibility"))?.[1] ?? "";
  const matrix = /^ {8}os: (.*)$/m.exec(jobText("node"))?.[1] ?? "";
  const stress = /^ {4}if: (.*)$/m.exec(jobText("stress"))?.[1] ?? "";
  const fail =
    /^ {8}if: (.*)$/m.exec(
      stepOf(ciNode, "Fail when a job failed, was cancelled or did not run"),
    )?.[1] ?? "";
  const github = { event_name: event, event: {} };
  const ran = evaluate(gate, { github, inputs }) === true;
  const picked = ran
    ? runStep(ciNode, pickStep, root, {
        ...fakes(weekday).env,
        FAKE_VISIBILITY: visibility,
        EVENT: event,
        WINDOWS: String(inputs.windows),
      })
    : undefined;
  assert.equal(picked?.status ?? 0, 0, picked?.stderr);
  const outputs = Object.fromEntries(
    (picked?.outputs ?? "")
      .split("\n")
      .filter((line) => line !== "")
      .map((line): [string, string] => {
        const [name = "", value = ""] = line.split("=");
        return [name, value];
      }),
  );
  const tier =
    event === "schedule" || (event === "workflow_dispatch" && inputs.nightly)
      ? "nightly"
      : "full";
  const needs = {
    eligibility: { result: ran ? "success" : "skipped", outputs },
    node: { result: "success", outputs: { tier } },
  };
  const stressRuns =
    evaluate(stress.replace(/!cancelled\(\)/g, "true"), { needs }) === true;
  const stressResult = stressRuns ? "success" : "skipped";
  const results = [
    "skipped",
    "skipped",
    "success",
    stressResult,
    "skipped",
    "skipped",
    "skipped",
    "skipped",
  ];
  const checks =
    evaluate(fail.replaceAll("needs.*.result", JSON.stringify(results)), {
      needs: {
        ...needs,
        stress: { result: stressResult },
        "e2e-suite": { result: "skipped", outputs: {} },
        e2e: { result: "skipped" },
        "e2e-report": { result: "skipped" },
      },
    }) !== true;
  return {
    os: evaluate(matrix, { github, inputs, needs }),
    stress: stressRuns,
    checks,
  };
};
