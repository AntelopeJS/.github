import assert from "node:assert/strict";
import { test } from "node:test";
import { routeFetcher, run } from "./helpers/nightly-api.ts";
import { day } from "./helpers/nightly.ts";
import { parseJson, type Json } from "./json.ts";
import { collectNightlies, parseAnnotations } from "./nightly-github.ts";
import {
  failuresOf,
  formatNightlyMarkdown,
  nightlyReport,
  parseNightlyDataset,
  type RepoNightlies,
} from "./nightly.ts";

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

/** What `collectNightlies` reads when the API answers `answers` before the default routes. */
async function collected(
  answers: Record<string, Json>,
): Promise<RepoNightlies> {
  process.env.GH_TOKEN = "test-token";
  const { fetcher } = routeFetcher(answers);
  const { repos } = await collectNightlies(
    { org: "AntelopeJS", days: 30, to: new Date(day(20)), concurrency: 2 },
    fetcher,
  );
  return repos[0];
}

test("a repository with more scheduled or queue runs than the 1,000 the API lists keeps its oldest ones", async () => {
  const start = Date.parse(day(1));
  const all = (event: string) =>
    Array.from({ length: 1500 }, (_, index) => {
      const at = new Date(start + index * 1000).toISOString();
      return {
        ...run(index + 1, `s${index}`, "success", at, { event }),
        created_at: at,
      };
    }).toReversed();
  const listed = { schedule: all("schedule"), merge_group: all("merge_group") };
  const { fetcher } = routeFetcher();
  process.env.GH_TOKEN = "test-token";
  const { repos } = await collectNightlies(
    { org: "AntelopeJS", days: 30, to: new Date(day(20)), concurrency: 2 },
    async (input) => {
      const url = new URL(String(input));
      const event = url.searchParams.get("event");
      if (event !== "schedule" && event !== "merge_group")
        return fetcher(input);
      const [from, until] = (url.searchParams.get("created") ?? "")
        .split("..")
        .map(Date.parse);
      const runs = listed[event].filter(
        ({ created_at: at }) =>
          Date.parse(at) >= from && Date.parse(at) <= until,
      );
      const size = Number(url.searchParams.get("per_page"));
      const page = Number(url.searchParams.get("page") ?? 1);
      return Response.json({
        total_count: runs.length,
        workflow_runs: runs
          .slice(0, 1000)
          .slice((page - 1) * size, page * size),
      });
    },
  );
  assert.equal(repos[0].nightlies.length, 1500);
  assert.equal(repos[0].nightlies[0].id, 1);
  assert.equal(Object.keys(repos[0].queue).length, 1500);
});

const jobsPath = (id: number): string =>
  `/repos/AntelopeJS/dms/actions/runs/${id}/jobs?filter=all&per_page=100&page=1`;
const annotationsPath = (id: number): string =>
  `/repos/AntelopeJS/dms/check-runs/${id}/annotations?per_page=50`;
const apiJob = (id: number, name: string, conclusion: string, attempt = 1) => ({
  id,
  name,
  run_attempt: attempt,
  conclusion,
  steps: [{ name: "Run tests", conclusion }],
});

test("a job past its timeout is a failure, although the API calls it cancelled, and a job someone cancelled is not", async () => {
  const timeout = "The job has exceeded the maximum execution time of 2h0m0s";
  const repo = await collected({
    [jobsPath(3)]: {
      jobs: [
        apiJob(31, "ci / Stress", "cancelled"),
        apiJob(32, "ci / Node 24", "cancelled"),
        apiJob(33, "ci / checks", "failure"),
      ],
    },
    [annotationsPath(31)]: [{ annotation_level: "failure", message: timeout }],
    [annotationsPath(32)]: [
      { annotation_level: "failure", message: "The operation was canceled." },
    ],
  });
  assert.deepEqual(
    failuresOf(repo, 0)
      .filter((failure) => failure.nightly.id === 3)
      .map((failure) => [failure.job, failure.kind, failure.tests]),
    [["ci / Stress", "test", [timeout]]],
  );
});

test("a nightly that a re-run turned green keeps the failure of its first attempt", async () => {
  const repo = await collected({
    schedule: {
      workflow_runs: [
        run(1, "a", "success", day(16)),
        { ...run(2, "b", "success", day(17)), run_attempt: 2 },
        run(3, "c", "success", day(18)),
      ],
    },
    [jobsPath(2)]: {
      jobs: [
        apiJob(20, "ci / Test 24", "failure"),
        apiJob(21, "ci / Test 24", "success", 2),
      ],
    },
  });
  const report = nightlyReport({
    org: "AntelopeJS",
    to: day(20),
    days: 30,
    repos: [repo],
  });
  assert.deepEqual(
    report.failures.map(({ job, verdict }) => [job, verdict]),
    [["ci / Test 24", "flake"]],
  );
  assert.equal(report.repos[0].failedNightlies, 0);
  assert.match(
    formatNightlyMarkdown(report),
    /^\| dms \| 3 \| 0 \| 0 \| 0 \| 0 \| 0 \| 1 \| 0 \| 0 \|$/m,
  );
});
