import {
  isList,
  isNumber,
  isObject,
  isText,
  isTextOrNull,
  type Json,
} from "./json.ts";
import { isTier, type Dataset, type Job, type Run } from "./metrics-types.ts";

function savedJob(raw: Json): Job | null {
  if (!isObject(raw) || !isText(raw.name)) return null;
  const { conclusion, createdAt, startedAt, completedAt } = raw;
  if (
    !isTextOrNull(conclusion) ||
    !isTextOrNull(createdAt) ||
    !isTextOrNull(startedAt) ||
    !isTextOrNull(completedAt)
  )
    return null;
  return { name: raw.name, conclusion, createdAt, startedAt, completedAt };
}

function savedRun(raw: Json): Run | null {
  if (!isObject(raw) || !isNumber(raw.id) || !isTextOrNull(raw.conclusion))
    return null;
  const { repo, workflow, path, event, status, startedAt, updatedAt } = raw;
  if (
    !isText(repo) ||
    !isText(workflow) ||
    !isText(path) ||
    !isText(event) ||
    !isText(status) ||
    !isText(startedAt) ||
    !isText(updatedAt)
  ) {
    return null;
  }
  const run: Run = {
    repo,
    id: raw.id,
    workflow,
    path,
    event,
    status,
    conclusion: raw.conclusion,
    startedAt,
    updatedAt,
  };
  if (isList(raw.jobs))
    run.jobs = raw.jobs.flatMap((job) => savedJob(job) ?? []);
  if (isText(raw.tier) && isTier(raw.tier)) run.tier = raw.tier;
  return run;
}

/** A dataset that `--save` wrote, or `null` when the value is not one. */
export function parseDataset(raw: Json): Dataset | null {
  if (
    !isObject(raw) ||
    !isText(raw.to) ||
    !isNumber(raw.days) ||
    !isList(raw.runs)
  )
    return null;
  const runs = raw.runs.map(savedRun);
  if (runs.some((run) => run === null)) return null;
  return { to: raw.to, days: raw.days, runs: runs.flatMap((run) => run ?? []) };
}
