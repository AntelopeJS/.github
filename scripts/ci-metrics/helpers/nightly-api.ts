import type { Json } from "../json.ts";
import { day } from "./nightly.ts";

export const run = (
  id: number,
  sha: string,
  conclusion: string,
  startedAt: string,
  fields: { event?: string; name?: string } = {},
) => ({
  id,
  name: "ci",
  event: "schedule",
  status: "completed",
  conclusion,
  head_sha: sha,
  run_started_at: startedAt,
  updated_at: startedAt,
  html_url: `u${id}`,
  ...fields,
});

export const routes = {
  "/orgs/AntelopeJS/repos?type=all&per_page=100&page=1": [
    { name: "dms", default_branch: "main" },
    { name: "cloud", default_branch: "develop" },
  ],
  "/orgs/AntelopeJS/repos?type=all&per_page=100&page=2": [],
  "/repos/AntelopeJS/dms/rules/branches/main": [
    { type: "pull_request" },
    { type: "merge_queue" },
  ],
  "/repos/AntelopeJS/cloud/rules/branches/develop": [{ type: "pull_request" }],
  schedule: {
    workflow_runs: [
      run(3, "c", "failure", day(18)),
      run(1, "a", "success", day(16)),
      run(2, "b", "failure", day(17)),
      run(9, "b", "failure", day(17), { name: "stale" }),
    ],
  },
  merge_group: {
    workflow_runs: [
      run(5, "b", "failure", day(17), { event: "merge_group" }),
      run(6, "b", "success", day(17), { event: "merge_group" }),
      run(7, "c", "success", day(18), { event: "merge_group" }),
    ],
  },
  "/repos/AntelopeJS/dms/actions/runs/2/jobs?filter=all&per_page=100&page=1": {
    jobs: [
      {
        id: 20,
        name: "ci / Test 24",
        run_attempt: 1,
        conclusion: "failure",
        steps: [{ name: "Run tests", conclusion: "failure" }],
      },
    ],
  },
  "/repos/AntelopeJS/dms/actions/runs/3/jobs?filter=all&per_page=100&page=1": {
    jobs: [
      {
        id: 30,
        name: "ci / Test 24",
        run_attempt: 1,
        conclusion: "failure",
        steps: [{ name: "Run tests", conclusion: "failure" }],
      },
    ],
  },
  "/repos/AntelopeJS/dms/compare/a...b?per_page=100&page=1": {
    commits: [{ sha: "b" }],
  },
  "/repos/AntelopeJS/dms/compare/a...c?per_page=100&page=1": {
    commits: [{ sha: "b" }, { sha: "c" }],
  },
  "/repos/AntelopeJS/dms/check-runs/20/annotations?per_page=50": [
    { annotation_level: "failure", title: "route", message: "expected 200" },
  ],
  "/repos/AntelopeJS/dms/check-runs/30/annotations?per_page=50": [],
};

/** A fetch that answers from `answers`, then from `routes`, and records each path it served. */
export function routeFetcher(answers: Record<string, Json> = {}) {
  const routeTable = new Map(Object.entries({ ...routes, ...answers }));
  const seen: string[] = [];
  const fetcher = async (input: string | URL | Request): Promise<Response> => {
    const path = String(input).replace("https://api.github.com", "");
    seen.push(path);
    const event = /[?&]event=(\w+)/.exec(path)?.[1];
    const body =
      event === undefined
        ? routeTable.get(path)
        : path.endsWith("&page=1")
          ? routeTable.get(event)
          : { workflow_runs: [] };
    return body === undefined
      ? new Response("{}", { status: 404 })
      : Response.json(body);
  };
  return { seen, fetcher };
}
