/** The tiers the shared `Tier` job prints, plus `unknown` for a sampled run whose tier no log names. */
export const tiers = [
  "none",
  "draft",
  "fast",
  "full",
  "queue",
  "nightly",
  "unknown",
] as const;
export type Tier = (typeof tiers)[number];

/** A job of a run, as `jobs?filter=latest` lists it. */
export interface Job {
  name: string;
  conclusion: string | null;
  createdAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

/** A workflow run. `jobs` and `tier` are set on the runs the collector sampled. */
export interface Run {
  repo: string;
  id: number;
  workflow: string;
  path: string;
  event: string;
  status: string;
  conclusion: string | null;
  startedAt: string;
  updatedAt: string;
  jobs?: Job[];
  tier?: Tier;
}

/** A run the collector sampled. */
export type SampledRun = Run & { jobs: Job[] };

/** The runs started in the `days` before `to`. */
export interface Dataset {
  to: string;
  days: number;
  runs: Run[];
}

/** The first and last instants of a dataset's window. */
export interface DatasetWindow {
  from: string;
  to: string;
  days: number;
}

/** The job-minutes per week of one workflow of one repository. */
export interface WorkflowEstimate {
  repo: string;
  workflow: string;
  runs: number;
  jobMinutesPerWeek: number;
}

/** The estimate of each workflow with a sampled run, and the completed runs of the workflows with none. */
export interface MinutesEstimate {
  groups: WorkflowEstimate[];
  unsampled: number;
}

/**
 * The two run sets a report reads. `ci` holds the CI runs behind the counts, wall-clocks, tiers and queue
 * times; `org` holds every workflow run behind the job-minutes per week. A live collection passes one
 * dataset as both.
 */
export interface Inputs {
  ci: Dataset;
  org: Dataset;
}

/** Count, median and 90th percentile of a sample; `null` when the sample is empty. */
export interface Stat {
  n: number;
  median: number | null;
  p90: number | null;
}

export interface TierStat {
  wallMinutes: Stat;
  jobMinutes: Stat;
}

export interface RepoReport {
  repo: string;
  runs: number;
  completed: number;
  cancelledShare: number | null;
  failedShare: number | null;
  wallMinutesByEvent: Record<string, Stat>;
  sampled: number;
  jobMinutesPerRun: Stat;
  byTier: Partial<Record<Tier, TierStat>>;
  queueSeconds: Stat;
  ciJobMinutesPerWeek: number | null;
}

export interface WorkflowMinutes {
  workflow: string;
  repos: number;
  runsPerWeek: number;
  jobMinutesPerWeek: number;
}

export interface Report {
  window: { ci: DatasetWindow; org: DatasetWindow };
  ci: {
    repos: number;
    runs: number;
    completed: number;
    cancelledShare: number | null;
    failedShare: number | null;
    wallMinutesByEvent: Record<string, Stat>;
    /** Wall-clock per event over the runs that succeeded or failed, which a change in the cancel rate leaves alone. */
    finishedWallMinutesByEvent: Record<string, Stat>;
    byTier: Partial<Record<Tier, TierStat>>;
    queueSeconds: Stat & { overMinuteShare: number | null };
  };
  org: {
    completedRuns: number;
    unsampledRuns: number;
    jobMinutesPerWeek: number;
    ciJobMinutesPerWeek: number;
    byWorkflow: WorkflowMinutes[];
    byRepo: { repo: string; jobMinutesPerWeek: number; share: number }[];
  };
  focus: {
    repo: string;
    shareOfOrgJobMinutes: number | null;
    pullRequestWallMinutes: Stat;
    finishedPullRequestWallMinutes: Stat;
    full: TierStat;
    fast: TierStat;
    queue: TierStat;
    shardMinutes: Record<string, Stat>;
  };
  /** The repositories whose median job-minutes per run is under the ceiling, and the wall-clock of their sampled runs that went on to their checks. */
  smallModules: { repos: string[]; wallSeconds: Stat };
  repos: RepoReport[];
}

/** What a report singles out: the repository it details, and the ceiling under which a repository is small. */
export interface ReportOptions {
  focus: string;
  smallJobMinutes: number;
}

export const defaultReportOptions: ReportOptions = {
  focus: "dms",
  smallJobMinutes: 5,
};

export const isTier = (value: string): value is Tier =>
  tiers.some((tier) => tier === value);
