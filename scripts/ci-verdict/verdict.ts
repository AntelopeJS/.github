import { parse } from "yaml";
import { isList, isObject, isText, type Json } from "../ci-metrics/json.ts";

/** A job of a workflow, as the verdict rules read it. */
export interface Job {
  readonly id: string;
  /** The name GitHub gives the job's check: its `name`, else its id. */
  readonly check: string;
  readonly uses: string | undefined;
  /** The `with.needs` input of a call, which ci-verdict.yml reads. */
  readonly forwarded: string | undefined;
  readonly needs: readonly string[];
  readonly condition: string | undefined;
}

/** A status check that a ruleset of a repository's default branch requires. */
export interface RequiredCheck {
  readonly context: string;
  readonly ruleset: string;
}

/** A repository with a `.github/workflows/ci.yml`. */
export interface Repository {
  readonly name: string;
  readonly workflow: string;
  readonly required: readonly RequiredCheck[];
}

/** The check that gates every job of a workflow, and what keeps it from doing so. */
export interface Verdict {
  readonly check: string;
  readonly problems: readonly string[];
}

const SHARED_CI = /^AntelopeJS\/\.github\/\.github\/workflows\/ci-node\.yml@/;
const SHARED_VERDICT =
  /^AntelopeJS\/\.github\/\.github\/workflows\/ci-verdict\.yml@/;

/** What a call of ci-verdict.yml forwards in its `needs` input: the results of every job it needs. */
const FORWARDED_NEEDS = "${{ toJSON(needs) }}";

/** The value of a YAML text. */
export function parseYaml(text: string): Json {
  // SAFETY: yaml's default core schema yields only strings, numbers, booleans, null, arrays and string-keyed objects of them.
  return parse(text) as Json;
}

function needsOf(value: Json | undefined): string[] {
  if (isText(value)) return [value];
  return isList(value) ? value.filter(isText) : [];
}

const textOf = (value: Json | undefined): string | undefined =>
  isText(value) ? value : undefined;

/** The jobs of a workflow file. */
export function jobsOf(workflow: string): Job[] {
  const parsed = parseYaml(workflow);
  const jobs = isObject(parsed) && isObject(parsed.jobs) ? parsed.jobs : {};
  return Object.entries(jobs).map(([id, raw]) => {
    const job = isObject(raw) ? raw : {};
    const forwarded = isObject(job.with) ? textOf(job.with.needs) : undefined;
    return {
      id,
      check: textOf(job.name) ?? id,
      uses: textOf(job.uses),
      forwarded,
      needs: needsOf(job.needs),
      condition: textOf(job.if),
    };
  });
}

/** `if: ${{ !cancelled() }}`, with or without the `${{ }}`, and nothing else. */
const NOT_CANCELLED = /^(\$\{\{\s*)?!\s*cancelled\(\)(\s*\}\})?$/;

/** The check of ci-node.yml that reports the whole run, `ci / checks` for a caller job named `ci`: its gate job. */
export const SHARED_CI_VERDICT_JOB = "checks";

/**
 * The verdict of a workflow: its `verdict` job, which is either inline or a call of ci-verdict.yml that reports
 * `verdict / verdict` and forwards `${{ toJSON(needs) }}`, or the `checks` of ci-node.yml when the workflow is one
 * ci-node.yml call (ci-node.yml itself has no `verdict` job: `checks` is its one reporting check, so a run
 * pays at most one queue hop for it, not two). Any other job needs a `verdict` job of the workflow's own that needs it and
 * runs with `if: ${{ !cancelled() }}`: a failed need skips a job without a status function, and a skipped required
 * check passes, while `always()` also runs it in a cancelled run, which then waits for a runner of the pool only to
 * fail. Under `!cancelled()`, a cancelled run's verdict ends cancelled without a runner, and that blocks a merge.
 */
export function verdictOf(jobs: readonly Job[]): Verdict {
  const id = "verdict";
  const verdict = jobs.find((job) => job.id === id);
  const [only] = jobs;
  if (
    verdict === undefined &&
    jobs.length === 1 &&
    SHARED_CI.test(only.uses ?? "")
  ) {
    return { check: `${only.check} / ${SHARED_CI_VERDICT_JOB}`, problems: [] };
  }
  if (verdict === undefined) {
    const ids = jobs.map((job) => job.id).join(", ");
    return {
      check: id,
      problems: [
        `ci.yml is not a single ci-node.yml call (jobs ${ids}) and has no ${id} job`,
      ],
    };
  }
  const missing = jobs
    .filter((job) => job !== verdict && !verdict.needs.includes(job.id))
    .map((job) => job.id);
  const problems =
    missing.length === 0
      ? []
      : [`its ${id} job does not need ${missing.join(", ")}`];
  const shared = SHARED_VERDICT.test(verdict.uses ?? "");
  if (shared && verdict.forwarded?.trim() !== FORWARDED_NEEDS) {
    problems.push(
      `its ${id} job does not forward with: needs: ${FORWARDED_NEEDS}, so ci-verdict.yml cannot read the results of the jobs it gates`,
    );
  }
  const condition = (verdict.condition ?? "").trim();
  if (/\balways\(\)/.test(condition)) {
    problems.push(
      `its ${id} job runs with if: always(), so a cancelled run still waits for a runner to fail it; use if: \${{ !cancelled() }}`,
    );
  } else if (!NOT_CANCELLED.test(condition)) {
    problems.push(
      `its ${id} job does not run with if: \${{ !cancelled() }}, so a failed job skips it and the skipped check passes`,
    );
  }
  return {
    check: shared ? `${verdict.check} / ${id}` : verdict.check,
    problems,
  };
}

/**
 * The checks of the jobs that the `verdict` job needs. The caller's file does not name the checks of a reusable workflow,
 * so only a call of ci-node.yml counts.
 */
function gatedChecks(jobs: readonly Job[]): string[] {
  const needs = jobs.find(({ id }) => id === "verdict")?.needs ?? [];
  return jobs
    .filter(({ id }) => needs.includes(id))
    .flatMap(({ check, uses }) => {
      if (uses === undefined) return [check];
      return SHARED_CI.test(uses)
        ? [`${check} / ${SHARED_CI_VERDICT_JOB}`]
        : [];
    });
}

/** What keeps the merge queue of a repository from waiting on its verdict, or on nothing but the checks it gates. */
export function problemsOf(repository: Repository): string[] {
  const jobs = jobsOf(repository.workflow);
  const { check, problems } = verdictOf(jobs);
  const gated = new Set([check, ...gatedChecks(jobs)]);
  const others = repository.required
    .filter(({ context }) => !gated.has(context))
    .map(
      ({ context, ruleset }) => `${ruleset} requires ${context}, not ${check}`,
    );
  const unrequired = repository.required.some(
    ({ context }) => context === check,
  )
    ? []
    : [`no ruleset requires ${check}`];
  return [...problems, ...others, ...unrequired];
}
