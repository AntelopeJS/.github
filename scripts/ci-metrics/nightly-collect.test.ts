import assert from "node:assert/strict";
import { test } from "node:test";
import { routeFetcher } from "./helpers/nightly-api.ts";
import { day } from "./helpers/nightly.ts";
import { parseJson } from "./json.ts";
import { collectNightlies, parseAnnotations } from "./nightly-github.ts";
import { nightlyReport, parseNightlyDataset } from "./nightly.ts";

test("annotations keep the failures and drop the exit code line", () => {
  assert.deepEqual(
    parseAnnotations([
      {
        annotation_level: "failure",
        message: "Process completed with exit code 1.",
      },
      {
        annotation_level: "warning",
        message: "pnpm run test failed in the merge queue.",
      },
      {
        annotation_level: "failure",
        title: "test/route.test.ts > answers",
        message: "AssertionError: expected 404\n  at line 3",
      },
    ]),
    ["test/route.test.ts > answers: AssertionError: expected 404"],
  );
});

test("the collector reads only repositories with a merge queue and the facts their failures need", async () => {
  process.env.GH_TOKEN = "test-token";
  const { seen, fetcher } = routeFetcher();
  const collected = await collectNightlies(
    { org: "AntelopeJS", days: 30, to: new Date(day(20)), concurrency: 2 },
    fetcher,
  );
  assert.ok(
    !seen.some((path) => path.includes("/cloud/actions")),
    "a repository without a merge queue is not read",
  );
  const [dms] = collected.repos;
  assert.deepEqual(
    dms.nightlies.map((one) => one.id),
    [1, 2, 3],
  );
  assert.deepEqual(dms.queue, { b: "success", c: "success" });
  assert.deepEqual(Object.keys(dms.commits).sort(), ["a...b", "a...c"]);
  assert.deepEqual(dms.annotations, { 20: ["route: expected 200"], 30: [] });
  assert.deepEqual(
    parseNightlyDataset(parseJson(JSON.stringify(collected))),
    collected,
  );
  const result = nightlyReport(collected);
  assert.deepEqual(
    result.failures.map((failure) => [
      failure.nightly.id,
      failure.verdict,
      failure.tests,
    ]),
    [
      [2, "missed", ["route: expected 200"]],
      [3, "pending", []],
    ],
  );
  assert.equal(result.counts.missed, 1);
});
