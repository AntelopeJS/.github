import {
  isTier,
  tiers,
  defaultReportOptions,
  type Dataset,
  type DatasetWindow,
  type Inputs,
  type Job,
  type MinutesEstimate,
  type RepoReport,
  type Report,
  type ReportOptions,
  type Run,
  type SampledRun,
  type Stat,
  type Tier,
  type TierStat,
} from "./metrics-types.ts";
const minuteMs = 60_000;
const dayMs = 86_400_000;
const watchedEvents = ["pull_request", "merge_group", "push", "schedule"];
const shardPattern = /\bbuilder:\d+\b/;

const time = (iso: string): number => Date.parse(iso);

/** The `p` quantile of `values`, interpolated linearly between the two closest ranks. */
export function quantile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (sorted.length - 1) * p;
  const low = Math.floor(rank);
  const high = Math.min(low + 1, sorted.length - 1);
  return sorted[low] + (sorted[high] - sorted[low]) * (rank - low);
}

const round = (value: number | null): number | null =>
  value === null ? null : Math.round(value * 100) / 100;

export function stat(values: readonly number[]): Stat {
  return {
    n: values.length,
    median: round(quantile(values, 0.5)),
    p90: round(quantile(values, 0.9)),
  };
}

const share = (part: number, whole: number): number | null =>
  whole === 0 ? null : round(part / whole);

/** Seconds a job ran; a skipped job, or one that never started or ended, ran none. */
export function jobSeconds(job: Job): number {
  if (
    job.conclusion === "skipped" ||
    job.startedAt === null ||
    job.completedAt === null
  )
    return 0;
  return Math.max(0, (time(job.completedAt) - time(job.startedAt)) / 1000);
}

/** The job-minutes of a run: the durations of its jobs that ran, summed. */
export function jobMinutes(jobs: readonly Job[]): number {
  return jobs.reduce((sum, job) => sum + jobSeconds(job), 0) / 60;
}

/** The wall-clock of a run, from `run_started_at` to `updated_at`. */
export function wallMinutes(run: Run): number {
  return (time(run.updatedAt) - time(run.startedAt)) / minuteMs;
}

/**
 * Seconds a job that ran waited for a runner, from `created_at` to `started_at`. A re-run of the failed jobs lists each
 * job that passed again, created at the re-run and started before it: that job did not wait.
 */
export function queueSeconds(job: Job): number | null {
  if (
    job.conclusion === "skipped" ||
    job.createdAt === null ||
    job.startedAt === null
  )
    return null;
  const seconds = (time(job.startedAt) - time(job.createdAt)) / 1000;
  return seconds < 0 ? null : seconds;
}

/**
 * The tier a job log names: the `ANTELOPEJS_CI_TIER` the shared workflow exports to its jobs, else the `TIER` input of
 * the step that picks the jobs from the tier, which does not hold the `nightly` a dispatch asked for.
 */
export function parseTier(log: string): Tier | undefined {
  const match =
    /^\S*\s+ANTELOPEJS_CI_TIER: (\w+)\s*$/m.exec(log) ??
    /^\S*\s+TIER: (\w+)\s*$/m.exec(log);
  return match !== null && isTier(match[1]) ? match[1] : undefined;
}

/** Whether a job is the shared workflow's `Tier` job, called directly or through a caller's `ci` job. */
export const isTierJob = (job: Job): boolean => /(^|\/ )Tier$/.test(job.name);

/** Whether a run is a repository's CI run, which the organization names `ci` or `CI`. */
export const isCi = (run: Run): boolean => run.workflow.toLowerCase() === "ci";

/** Up to `size` of `runs`, spread evenly over their start times, so a sample spans the whole window. */
export function pickSample(runs: readonly Run[], size: number): Run[] {
  const sorted = [...runs].sort(
    (a, b) => time(a.startedAt) - time(b.startedAt) || a.id - b.id,
  );
  if (sorted.length <= size) return sorted;
  if (size <= 0) return [];
  if (size === 1) return [sorted[Math.floor((sorted.length - 1) / 2)]];
  return Array.from(
    { length: size },
    (_, index) =>
      sorted[Math.round((index * (sorted.length - 1)) / (size - 1))],
  );
}

/** The first and last instants of a dataset's window. */
export function windowOf(dataset: Dataset): DatasetWindow {
  return {
    from: new Date(time(dataset.to) - dataset.days * dayMs).toISOString(),
    to: dataset.to,
    days: dataset.days,
  };
}

const sampled = (runs: readonly Run[]): SampledRun[] =>
  runs.filter((run): run is SampledRun => run.jobs !== undefined);

function groupBy<T>(
  items: readonly T[],
  key: (item: T) => string,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = key(item);
    const group = groups.get(name);
    if (group === undefined) groups.set(name, [item]);
    else group.push(item);
  }
  return groups;
}

function conclusions(
  runs: readonly Run[],
): Pick<RepoReport, "runs" | "completed" | "cancelledShare" | "failedShare"> {
  const completed = runs.filter((run) => run.status === "completed");
  return {
    runs: runs.length,
    completed: completed.length,
    cancelledShare: share(
      completed.filter((run) => run.conclusion === "cancelled").length,
      completed.length,
    ),
    failedShare: share(
      completed.filter((run) => run.conclusion === "failure").length,
      completed.length,
    ),
  };
}

const finished = (run: Run): boolean =>
  run.conclusion === "success" || run.conclusion === "failure";

function wallByEvent(
  runs: readonly Run[],
  keep: (run: Run) => boolean = (run) => run.status === "completed",
): Record<string, Stat> {
  const completed = runs.filter(keep);
  return Object.fromEntries(
    watchedEvents.map((event) => [
      event,
      stat(completed.filter((run) => run.event === event).map(wallMinutes)),
    ]),
  );
}

function tierStat(runs: readonly SampledRun[]): TierStat {
  return {
    wallMinutes: stat(runs.map(wallMinutes)),
    jobMinutes: stat(runs.map((run) => jobMinutes(run.jobs))),
  };
}

function byTier(runs: readonly SampledRun[]): Partial<Record<Tier, TierStat>> {
  const groups = groupBy(runs, (run) => run.tier ?? "unknown");
  return Object.fromEntries(
    tiers.flatMap((tier) => {
      const group = groups.get(tier);
      return group === undefined ? [] : [[tier, tierStat(group)]];
    }),
  );
}

function queueTimes(runs: readonly SampledRun[]): number[] {
  return runs.flatMap((run) =>
    run.jobs.flatMap((job) => {
      const seconds = queueSeconds(job);
      return seconds === null ? [] : [seconds];
    }),
  );
}

/**
 * The job-minutes per week of each workflow of each repository: the mean job-minutes of its sampled
 * completed runs times its completed runs, over the weeks of the window. A workflow with no sampled run
 * counts in `unsampled`.
 */
export function estimateMinutes(dataset: Dataset): MinutesEstimate {
  const weeks = dataset.days / 7;
  const completed = dataset.runs.filter((run) => run.status === "completed");
  const groups = [
    ...groupBy(
      completed,
      (run) => `${run.repo}\n${run.path}\n${run.workflow}`,
    ).values(),
  ];
  let unsampled = 0;
  const estimates = groups.flatMap((runs) => {
    const minutes = sampled(runs).map((run) => jobMinutes(run.jobs));
    if (minutes.length === 0) {
      unsampled += runs.length;
      return [];
    }
    const mean =
      minutes.reduce((sum, value) => sum + value, 0) / minutes.length;
    return [
      {
        repo: runs[0].repo,
        workflow: runs[0].workflow,
        runs: runs.length,
        jobMinutesPerWeek: (mean * runs.length) / weeks,
      },
    ];
  });
  return { groups: estimates, unsampled };
}

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

function shardMinutes(runs: readonly SampledRun[]): Record<string, Stat> {
  const jobs = runs
    .flatMap((run) => run.jobs)
    .filter(
      (job) =>
        shardPattern.test(job.name) &&
        (job.conclusion === "success" || job.conclusion === "failure"),
    );
  const groups = groupBy(jobs, (job) => job.name);
  return Object.fromEntries(
    [...groups.keys()]
      .sort()
      .map((name) => [
        name,
        stat(groups.get(name)?.map((job) => jobSeconds(job) / 60) ?? []),
      ]),
  );
}

/**
 * Whether a run went on to its checks: it was not cancelled, and its tier is not `none` or `draft`. A run of the
 * shared workflow whose tier no log names skipped them when its lint job, or every Node.js job, skipped.
 */
export function ranChecks(run: SampledRun): boolean {
  if (run.conclusion === "cancelled") return false;
  if (run.tier !== undefined && run.tier !== "unknown")
    return run.tier !== "none" && run.tier !== "draft";
  if (!run.jobs.some(isTierJob)) return true;
  const ran = (jobs: Job[]): boolean =>
    jobs.some((job) => job.conclusion !== "skipped");
  const lint = run.jobs.filter((job) =>
    job.name.endsWith("Lint and typecheck"),
  );
  const node = run.jobs.filter(
    (job) => job.name.includes("/ Node ") || job.name.startsWith("Node "),
  );
  return ran(lint) && (node.length === 0 || ran(node));
}

function repoReports(
  ciRuns: readonly Run[],
  ciEstimates: MinutesEstimate["groups"],
): RepoReport[] {
  return [...groupBy(ciRuns, (run) => run.repo).entries()]
    .map(([repo, runs]): RepoReport => {
      const runSample = sampled(runs);
      const estimate = ciEstimates.filter((group) => group.repo === repo);
      return {
        repo,
        ...conclusions(runs),
        wallMinutesByEvent: wallByEvent(runs),
        sampled: runSample.length,
        jobMinutesPerRun: stat(runSample.map((run) => jobMinutes(run.jobs))),
        byTier: byTier(runSample),
        queueSeconds: stat(queueTimes(runSample)),
        ciJobMinutesPerWeek:
          estimate.length === 0
            ? null
            : round(sum(estimate.map((group) => group.jobMinutesPerWeek))),
      };
    })
    .sort(
      (a, b) =>
        (b.ciJobMinutesPerWeek ?? 0) - (a.ciJobMinutesPerWeek ?? 0) ||
        b.runs - a.runs,
    );
}

function ciReport(ciRuns: readonly Run[], repoCount: number): Report["ci"] {
  const ciSampled = sampled(ciRuns);
  const queue = queueTimes(ciSampled);
  return {
    repos: repoCount,
    ...conclusions(ciRuns),
    wallMinutesByEvent: wallByEvent(ciRuns),
    finishedWallMinutesByEvent: wallByEvent(ciRuns, finished),
    byTier: byTier(ciSampled),
    queueSeconds: {
      ...stat(queue),
      overMinuteShare: share(
        queue.filter((seconds) => seconds > 60).length,
        queue.length,
      ),
    },
  };
}

function orgReport(dataset: Dataset, org: MinutesEstimate): Report["org"] {
  const orgWeeks = dataset.days / 7;
  const orgTotal = sum(org.groups.map((group) => group.jobMinutesPerWeek));
  const workflows = groupBy(org.groups, (group) =>
    group.workflow.toLowerCase() === "ci" ? "ci" : group.workflow,
  );
  const repoMinutes = groupBy(org.groups, (group) => group.repo);
  const byRepo = [...repoMinutes.entries()]
    .map(([repo, groups]) => {
      const minutes = sum(groups.map((group) => group.jobMinutesPerWeek));
      return {
        repo,
        jobMinutesPerWeek: Math.round(minutes),
        share: round(minutes / orgTotal) ?? 0,
      };
    })
    .sort((a, b) => b.jobMinutesPerWeek - a.jobMinutesPerWeek);
  return {
    completedRuns: dataset.runs.filter((run) => run.status === "completed")
      .length,
    unsampledRuns: org.unsampled,
    jobMinutesPerWeek: Math.round(orgTotal),
    ciJobMinutesPerWeek: Math.round(
      sum(workflows.get("ci")?.map((group) => group.jobMinutesPerWeek) ?? []),
    ),
    byWorkflow: [...workflows.entries()]
      .map(([workflow, groups]) => ({
        workflow,
        repos: new Set(groups.map((group) => group.repo)).size,
        runsPerWeek: Math.round(
          sum(groups.map((group) => group.runs)) / orgWeeks,
        ),
        jobMinutesPerWeek: Math.round(
          sum(groups.map((group) => group.jobMinutesPerWeek)),
        ),
      }))
      .sort((a, b) => b.jobMinutesPerWeek - a.jobMinutesPerWeek),
    byRepo,
  };
}

function focusReport(
  ciRuns: readonly Run[],
  focus: string,
  byRepo: Report["org"]["byRepo"],
): Report["focus"] {
  const focusRuns = ciRuns.filter((run) => run.repo === focus);
  const focusSample = sampled(focusRuns);
  const ofTier = (tier: Tier): TierStat =>
    tierStat(focusSample.filter((run) => run.tier === tier));
  return {
    repo: focus,
    shareOfOrgJobMinutes:
      byRepo.find((repo) => repo.repo === focus)?.share ?? null,
    pullRequestWallMinutes: stat(
      focusRuns
        .filter(
          (run) => run.status === "completed" && run.event === "pull_request",
        )
        .map(wallMinutes),
    ),
    finishedPullRequestWallMinutes: stat(
      focusRuns
        .filter((run) => finished(run) && run.event === "pull_request")
        .map(wallMinutes),
    ),
    full: ofTier("full"),
    fast: ofTier("fast"),
    queue: ofTier("queue"),
    shardMinutes: shardMinutes(focusSample),
  };
}

function smallModulesReport(
  repos: readonly RepoReport[],
  ciSampled: readonly SampledRun[],
  smallJobMinutes: number,
): Report["smallModules"] {
  const small = repos.filter(
    (repo) =>
      repo.jobMinutesPerRun.median !== null &&
      repo.jobMinutesPerRun.median < smallJobMinutes,
  );
  const smallNames = new Set(small.map((repo) => repo.repo));
  return {
    repos: [...smallNames].sort(),
    wallSeconds: stat(
      ciSampled
        .filter((run) => smallNames.has(run.repo) && ranChecks(run))
        .map((run) => wallMinutes(run) * 60),
    ),
  };
}

/** The report of a pair of datasets. */
export function report(
  inputs: Inputs,
  options: ReportOptions = defaultReportOptions,
): Report {
  const ciRuns = inputs.ci.runs.filter(isCi);
  const ciEstimates = estimateMinutes({ ...inputs.ci, runs: ciRuns }).groups;
  const repos = repoReports(ciRuns, ciEstimates);
  const org = orgReport(inputs.org, estimateMinutes(inputs.org));
  return {
    window: { ci: windowOf(inputs.ci), org: windowOf(inputs.org) },
    ci: ciReport(ciRuns, repos.length),
    org,
    focus: focusReport(ciRuns, options.focus, org.byRepo),
    smallModules: smallModulesReport(
      repos,
      sampled(ciRuns),
      options.smallJobMinutes,
    ),
    repos,
  };
}
