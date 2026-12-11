import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  fakeEnv,
  nodeJob,
  root,
  runStep,
  succeeded,
} from "./helpers/harness.ts";
import { readText } from "./helpers/read.ts";
import { interpolateAll, scope, step } from "./helpers/workflow.ts";

describe("the test step", () => {
  const runTests = step(nodeJob, "Run tests");
  const cases = [
    {
      name: "a test that fails, then passes, in the merge queue marks the run flaky",
      tier: "queue",
      codes: "1 0",
      status: 0,
      calls: 2,
      flaky: "true",
    },
    {
      name: "a test that fails twice in the merge queue fails the job",
      tier: "queue",
      codes: "1 1",
      status: 1,
      calls: 2,
      flaky: undefined,
    },
    {
      name: "a pull request never retries a failed test",
      tier: "fast",
      codes: "1 0",
      status: 1,
      calls: 1,
      flaky: undefined,
    },
    {
      name: "a passing test runs once",
      tier: "queue",
      codes: "0",
      status: 0,
      calls: 1,
      flaky: undefined,
    },
  ];
  for (const { name, tier, codes, status, calls, flaky } of cases) {
    test(name, () => {
      const dir = mkdtempSync(join(root, "tests-"));
      const run = runStep(runTests, dir, {
        ...interpolateAll(runTests.env, {}),
        ...fakeEnv(dir, { ANTELOPEJS_CI_TIER: tier, FAKE_CODES: codes }),
      });
      assert.equal(run.status, status, run.stderr);
      assert.equal(readText(join(dir, "calls")).trim(), String(calls));
      assert.equal(run.outputs.flaky, flaky);
    });
  }
});

describe("the extra commands step", () => {
  const runExtra = step(nodeJob, "Run extra commands");
  const cases = [
    {
      name: "commands that fail, then pass, in the merge queue mark the run flaky",
      tier: "queue",
      codes: "1 0",
      status: 0,
      calls: 2,
      flaky: "true",
    },
    {
      name: "commands that fail twice in the merge queue fail the job",
      tier: "queue",
      codes: "1 1",
      status: 1,
      calls: 2,
      flaky: undefined,
    },
    {
      name: "a pull request never retries failed commands",
      tier: "fast",
      codes: "1 0",
      status: 1,
      calls: 1,
      flaky: undefined,
    },
    {
      name: "a nightly run never retries failed commands",
      tier: "nightly",
      codes: "1 0",
      status: 1,
      calls: 1,
      flaky: undefined,
    },
    {
      name: "passing commands run once",
      tier: "queue",
      codes: "0",
      status: 0,
      calls: 1,
      flaky: undefined,
    },
  ];
  for (const { name, tier, codes, status, calls, flaky } of cases) {
    test(name, () => {
      const dir = mkdtempSync(join(root, "extra-"));
      const env = interpolateAll(
        runExtra.env,
        scope("inputs", { "extra-commands": "pnpm run integration" }),
      );
      const run = runStep(runExtra, dir, {
        ...env,
        ...fakeEnv(dir, { ANTELOPEJS_CI_TIER: tier, FAKE_CODES: codes }),
      });
      assert.equal(run.status, status, run.stderr);
      assert.equal(readText(join(dir, "calls")).trim(), String(calls));
      assert.equal(run.outputs.flaky, flaky);
    });
  }

  test("the log of the first attempt, with its standard error, is the one the annotations read", () => {
    const dir = mkdtempSync(join(root, "extra-"));
    const env = interpolateAll(
      runExtra.env,
      scope("inputs", { "extra-commands": "pnpm run integration >&2" }),
    );
    succeeded(
      runStep(runExtra, dir, {
        ...env,
        ...fakeEnv(dir, { ANTELOPEJS_CI_TIER: "queue", FAKE_CODES: "1 0" }),
      }),
    );
    const log = readText(join(dir, "extra-attempt-1.log"));
    assert.match(log, /FAIL src\/flaky\.test\.ts attempt 1/);
    assert.doesNotMatch(log, /attempt 2/);
  });
});
