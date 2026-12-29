import { condition, evaluate } from "../workflows-helpers.ts";
import { ciNode } from "../workflows-ci-node-legs.ts";

/** Result overrides for each job the `ci-node.yml` gate needs, defaulting to `"skipped"` (`node` defaults to `"success"`). */
export interface GateInput {
  results?: Partial<
    Record<
      | "eligibility"
      | "shards"
      | "node"
      | "stress"
      | "formal"
      | "e2e-suite"
      | "e2e"
      | "e2e-report"
      | "rehearsal-plan"
      | "rehearsal",
      string
    >
  >;
  tier?: string;
  eligibilityOutputs?: Record<string, string>;
  e2eSuite?: string;
}

const failExpression = condition(
  "Fail when a job failed, was cancelled or did not run",
  ciNode,
);

/** Whether the gate's fail step triggers for the given job results and outputs. */
export function gateFails({
  results = {},
  tier = "queue",
  eligibilityOutputs = {},
  e2eSuite = "",
}: GateInput = {}): boolean {
  const all = {
    eligibility: "skipped",
    shards: "skipped",
    node: "success",
    stress: "skipped",
    formal: "skipped",
    "e2e-suite": "skipped",
    e2e: "skipped",
    "e2e-report": "skipped",
    "rehearsal-plan": "skipped",
    rehearsal: "skipped",
    ...results,
  };
  const needs = {
    ...Object.fromEntries(
      Object.entries(all).map(([job, result]) => [job, { result }]),
    ),
    eligibility: { result: all.eligibility, outputs: eligibilityOutputs },
    node: { result: all.node, outputs: { tier } },
    "e2e-suite": { result: all["e2e-suite"], outputs: { suite: e2eSuite } },
  };
  return (
    evaluate(
      failExpression.replaceAll(
        "needs.*.result",
        JSON.stringify(Object.values(all)),
      ),
      { needs },
    ) === true
  );
}
