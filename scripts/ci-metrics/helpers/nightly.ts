import type {
  Nightly,
  NightlyDataset,
  NightlyJob,
  RepoNightlies,
} from "../nightly.ts";

export const day = (n: number): string =>
  new Date(Date.UTC(2026, 10, n, 2, 25)).toISOString();

let nextId = 1;
export function job(
  name: string,
  conclusion: string,
  fields: Partial<NightlyJob> = {},
): NightlyJob {
  return {
    id: nextId++,
    name,
    attempt: 1,
    conclusion,
    started: true,
    failedStep: conclusion === "failure" ? "Run tests" : null,
    ...fields,
  };
}

export function nightly(n: number, sha: string, jobs?: NightlyJob[]): Nightly {
  const conclusion =
    jobs === undefined
      ? "success"
      : jobs.some((one) => one.conclusion === "failure")
        ? "failure"
        : "success";
  const built: Nightly = {
    id: 1000 + n,
    sha,
    startedAt: day(n),
    conclusion,
    url: `https://github.com/AntelopeJS/dms/actions/runs/${1000 + n}`,
  };
  if (jobs !== undefined) built.jobs = jobs;
  return built;
}

export function repo(
  nightlies: Nightly[],
  fields: Partial<RepoNightlies> = {},
): RepoNightlies {
  return {
    repo: "dms",
    nightlies,
    queue: {},
    commits: {},
    annotations: {},
    ...fields,
  };
}

export const dataset = (...repos: RepoNightlies[]): NightlyDataset => ({
  org: "AntelopeJS",
  to: day(20),
  days: 30,
  repos,
});
export const failing = (): NightlyJob[] => [
  job("ci / Test 24", "failure"),
  job("ci / checks", "failure"),
];
