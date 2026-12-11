import type { Report, Stat } from "./metrics-types.ts";

const fixed = (value: number | null, digits = 1): string =>
  value === null ? "-" : value.toFixed(digits);
const percent = (value: number | null): string =>
  value === null ? "-" : `${Math.round(value * 100)}%`;
const brief = (value: Stat, digits = 1): string =>
  `${fixed(value.median, digits)}/${fixed(value.p90, digits)} n=${value.n}`;

/** A short plain-text table of a report: medians and 90th percentiles as `median/p90 n=count`. */
export function formatTable(result: Report): string {
  const { ci, org, focus, smallModules, window } = result;
  const lines = [
    `CI runs ${window.ci.from.slice(0, 10)}..${window.ci.to.slice(0, 10)} (${window.ci.days} d): ${ci.runs} in ${ci.repos} repos, cancelled ${percent(ci.cancelledShare)}, failed ${percent(ci.failedShare)}`,
    `Wall-clock min by event: ${Object.entries(ci.wallMinutesByEvent)
      .map(([event, value]) => `${event} ${brief(value)}`)
      .join(" | ")}`,
    `  success or failure only: ${Object.entries(ci.finishedWallMinutesByEvent)
      .map(([event, value]) => `${event} ${brief(value)}`)
      .join(" | ")}`,
    `By tier (sampled), wall min; job-min: ${Object.entries(ci.byTier)
      .map(
        ([tier, value]) =>
          `${tier} ${brief(value.wallMinutes)}; ${brief(value.jobMinutes)}`,
      )
      .join(" | ")}`,
    `Queue s: ${brief(ci.queueSeconds)}, over 60 s ${percent(ci.queueSeconds.overMinuteShare)}`,
    `Org job-min/week (${window.org.days} d window): ${org.jobMinutesPerWeek}, ci ${org.ciJobMinutesPerWeek}, ${org.completedRuns} completed runs, ${org.unsampledRuns} unsampled`,
    `  top workflows: ${org.byWorkflow
      .slice(0, 5)
      .map((row) => `${row.workflow} ${row.jobMinutesPerWeek}`)
      .join(", ")}`,
    `  top repos: ${org.byRepo
      .slice(0, 5)
      .map(
        (row) => `${row.repo} ${row.jobMinutesPerWeek} (${percent(row.share)})`,
      )
      .join(", ")}`,
    `${focus.repo}: ${percent(focus.shareOfOrgJobMinutes)} of org job-min; PR wall min ${brief(focus.pullRequestWallMinutes)}, success or failure only ${brief(focus.finishedPullRequestWallMinutes)}`,
    ...(["full", "fast", "queue"] as const).map(
      (tier) =>
        `  ${tier}: wall min ${brief(focus[tier].wallMinutes)}; job-min ${brief(focus[tier].jobMinutes)}`,
    ),
    ...Object.entries(focus.shardMinutes).map(
      ([name, value]) => `  ${name}: min ${brief(value)}`,
    ),
    `Small modules (${smallModules.repos.length} repos): wall s ${brief(smallModules.wallSeconds, 0)}`,
    "",
    "repo                              runs  cancel  fail  job-min/run       ci job-min/week",
    ...result.repos.map(
      (repo) =>
        `${repo.repo.padEnd(32)} ${String(repo.runs).padStart(5)}  ${percent(repo.cancelledShare).padStart(6)}  ${percent(repo.failedShare).padStart(4)}  ${brief(repo.jobMinutesPerRun).padEnd(16)}  ${fixed(repo.ciJobMinutesPerWeek, 0)}`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}
