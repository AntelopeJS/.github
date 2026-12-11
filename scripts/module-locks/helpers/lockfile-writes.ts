import { parse } from "yaml";
import type { Json } from "../../ci-metrics/json.ts";
import { isList, isObject, isText, parseJson } from "../../ci-metrics/json.ts";

/** Where a pnpm command writes its lockfile: the workspace of the working directory, or the folder `--dir` names. */
export type LockfileScope = "root" | "nested";

/** One `pnpm` command of a workflow step that rewrites a `pnpm-lock.yaml`. */
export interface LockfileWrite {
  step: string;
  scope: LockfileScope;
  command: string;
  /** Whether the step's script reads `pnpm-workspace.yaml` or `pnpm-lock.yaml` paths, so the folders it locks come from the repository and not from one literal. */
  findsWorkspaces: boolean;
}

/** The pnpm options that take the next word as their value, so that word is never the subcommand. */
const VALUED_OPTIONS = new Set([
  "--dir",
  "-C",
  "--filter",
  "-F",
  "--reporter",
  "--loglevel",
]);
const INSTALL = new Set(["install", "i"]);
const UPDATE = new Set(["update", "up", "upgrade"]);
const WORKSPACE_FILES = /pnpm-(?:workspace|lock)\.yaml/;

const unquote = (word: string): string => word.replace(/^["']|["']$/g, "");

/** The scope of a pnpm command whose subcommand writes the lockfile, `undefined` for one that leaves it alone. */
function writeScope(words: string[]): LockfileScope | undefined {
  let dir: string | undefined;
  let subcommand: string | undefined;
  const flags = new Set<string>();
  for (let index = 0; index < words.length; index += 1) {
    const word = unquote(words[index]);
    if (subcommand === undefined && VALUED_OPTIONS.has(word)) {
      const value = unquote(words[index + 1] ?? "");
      if (word === "--dir" || word === "-C") dir = value;
      index += 1;
    } else if (word.startsWith("--dir=")) dir = word.slice("--dir=".length);
    else if (word.startsWith("-")) flags.add(word);
    else subcommand ??= word;
  }
  if (subcommand === undefined) return undefined;
  const writes =
    (INSTALL.has(subcommand) &&
      (flags.has("--no-frozen-lockfile") ||
        (flags.has("--lockfile-only") && !flags.has("--frozen-lockfile")))) ||
    UPDATE.has(subcommand) ||
    (subcommand === "dedupe" && !flags.has("--check"));
  if (!writes) return undefined;
  return dir === undefined || dir === "." ? "root" : "nested";
}

/** The pnpm commands of one `run` script, an `echo` line left out, with `\` continuations joined. */
function commandsOf(script: string): string[][] {
  return script
    .replace(/\\\n/g, " ")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("echo "))
    .flatMap((line) =>
      [...line.matchAll(/(?:^|[\s;&|({])pnpm\s+([^;&|)}\n]*)/g)].map((match) =>
        match[1].trim().split(/\s+/),
      ),
    );
}

function stepsOf(workflow: Json): { name: string; run: string }[] {
  if (!isObject(workflow) || !isObject(workflow.jobs)) return [];
  return Object.values(workflow.jobs).flatMap((job) => {
    if (!isObject(job) || !isList(job.steps)) return [];
    return job.steps.flatMap((step) =>
      isObject(step) && isText(step.run)
        ? [
            {
              name: isText(step.name) ? step.name : step.run.split("\n")[0],
              run: step.run,
            },
          ]
        : [],
    );
  });
}

/** Whether a workflow file is a reusable one, which callers run with their own checkout. */
export function isReusable(text: string): boolean {
  const workflow = parseJson(JSON.stringify(parse(text)));
  return (
    isObject(workflow) &&
    isObject(workflow.on) &&
    "workflow_call" in workflow.on
  );
}

/** Each pnpm command of the workflow `text` that writes a lockfile. */
export function lockfileWrites(text: string): LockfileWrite[] {
  return stepsOf(parseJson(JSON.stringify(parse(text)))).flatMap(
    ({ name, run }) =>
      commandsOf(run).flatMap((words) => {
        const scope = writeScope(words);
        return scope === undefined
          ? []
          : [
              {
                step: name,
                scope,
                command: `pnpm ${words.join(" ")}`,
                findsWorkspaces: WORKSPACE_FILES.test(run),
              },
            ];
      }),
  );
}

/** Whether the workflow `text` writes a lockfile at the root and never writes one in the nested workspaces its repository holds, which pnpm locks from their own folder. */
export function writesRootOnly(text: string): boolean {
  const writes = lockfileWrites(text);
  return (
    writes.some(({ scope }) => scope === "root") &&
    !writes.some(
      ({ scope, findsWorkspaces }) => scope === "nested" && findsWorkspaces,
    )
  );
}
