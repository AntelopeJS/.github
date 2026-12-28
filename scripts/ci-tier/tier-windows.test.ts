import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  ciNode,
  dayPath,
  mergeGroup,
  other,
  root,
  runStep,
  succeeded,
} from "./helpers/harness.ts";
import {
  block,
  interpolateAll,
  keyed,
  mapping,
  scope,
  step,
  stepOutputs,
} from "./helpers/workflow.ts";
import { nightly } from "./helpers/tier-contract.ts";

describe("the Windows legs and Stress", () => {
  const job = block(ciNode, ciNode.indexOf("  eligibility:"));
  const pick = step(
    job,
    "Pick the Windows legs and Stress from the event, the day and the repository visibility",
  );
  const monday = 1;
  const saturday = 6;
  const sunday = 7;
  const cases = [
    {
      name: "a weeknight schedule run skips both",
      github: other("schedule", "main"),
      day: monday,
      visibility: "public",
      expected: { visibility: "public", windows: "false", stress: "false" },
    },
    {
      name: "the Saturday schedule run skips both",
      github: other("schedule", "main"),
      day: saturday,
      visibility: "public",
      expected: { visibility: "public", windows: "false", stress: "false" },
    },
    {
      name: "the Sunday schedule run of a public repository runs both",
      github: other("schedule", "main"),
      day: sunday,
      visibility: "public",
      expected: { visibility: "public", windows: "true", stress: "true" },
    },
    {
      name: "the Sunday schedule run of a private repository runs Stress only",
      github: other("schedule", "main"),
      day: sunday,
      visibility: "private",
      expected: { visibility: "private", windows: "false", stress: "true" },
    },
    {
      name: "the Sunday schedule run with windows false runs Stress only",
      github: other("schedule", "main"),
      day: sunday,
      visibility: "public",
      windows: "false",
      expected: { visibility: "public", windows: "false", stress: "true" },
    },
    {
      name: "a workflow_dispatch with nightly on a weekday runs both",
      github: () => ({ ...other("workflow_dispatch", "fix/x")(), ...nightly }),
      day: monday,
      visibility: "public",
      expected: { visibility: "public", windows: "true", stress: "true" },
    },
    {
      name: "a merge group on a weekday keeps its Windows legs",
      github: mergeGroup,
      day: monday,
      visibility: "public",
      expected: { visibility: "public", windows: "true", stress: "true" },
    },
  ];
  cases.forEach(
    ({ name, github, day, visibility, windows = "true", expected }, index) => {
      test(name, () => {
        const dir = mkdtempSync(join(root, `eligibility-${index}-`));
        const context = { ...github(""), ...scope("inputs", { windows }) };
        const { outputs } = succeeded(
          runStep(pick, dir, {
            ...interpolateAll(pick.env, context),
            PATH: dayPath(day),
            GITHUB_REPOSITORY: "AntelopeJS/example",
            FAKE_GH_VISIBILITY: visibility,
          }),
        );
        assert.deepEqual(
          interpolateAll(
            mapping(keyed(job, "outputs")),
            stepOutputs(pick, outputs),
          ),
          expected,
        );
      });
    },
  );
});
