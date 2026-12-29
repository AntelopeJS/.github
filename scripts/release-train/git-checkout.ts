import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { exec, type RunResult, type System } from "./system.ts";

/** A package named on the command line: a GitHub repository or a local checkout, and a directory in it. */
export type Target =
  | { kind: "slug"; slug: string; directory: string }
  | { kind: "path"; path: string; directory: string };

/** A git checkout the train reads, with the GitHub repository it comes from. */
export interface Checkout {
  repository: string;
  slug: string;
}

/** The default branch the train reads and the git ref that names its head in the checkout. */
export interface Revision {
  branch: string;
  name: string;
}

/** A pull request merged into a branch: its merge commit on the branch, the head commit it merged and the branch it came from. */
export interface MergedPull {
  number: number;
  mergeCommit: string;
  head: string;
  branch: string;
}

/** Where one package lives in a checkout, and what the train reads beside it. */
export interface Place {
  directory: string;
  nested: readonly string[];
  /** The directories of the other listed packages of the same checkout. */
  siblings: readonly string[];
  merged: readonly MergedPull[];
}

const remotePattern = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/;

/** Runs git in a repository and returns its raw process result. */
export function runGit(
  system: System,
  repository: string,
  args: readonly string[],
): RunResult {
  return system.run("git", ["-C", repository, ...args]);
}

/** Runs git in a repository and returns its standard output, throwing on failure. */
export function git(
  system: System,
  repository: string,
  args: readonly string[],
): string {
  return exec(system, "git", ["-C", repository, ...args]);
}

/** The text of a tracked file at a revision, or null when the revision lacks that path. */
export function readFileAt(
  system: System,
  repository: string,
  revision: string,
  file: string,
): string | null {
  const listed = git(system, repository, [
    "ls-tree",
    "--name-only",
    revision,
    "--",
    file,
  ]).trim();
  return listed === ""
    ? null
    : git(system, repository, ["show", `${revision}:${file}`]);
}

/** Clones or fetches the repository of a target, or reads a local checkout as it is. */
export function openCheckout(target: Target, system: System): Checkout {
  if (target.kind === "path") {
    const inside = git(system, target.path, ["rev-parse", "--show-prefix"])
      .trim()
      .replace(/\/$/, "");
    if (inside !== "")
      throw new Error(
        `${target.path} is the folder ${inside} of a git checkout. Name it as <path to the checkout>:${inside}.`,
      );
    const url = git(system, target.path, [
      "remote",
      "get-url",
      "origin",
    ]).trim();
    const slug = remotePattern.exec(url)?.[1];
    if (slug === undefined)
      throw new Error(
        `The origin of ${target.path} is not a GitHub repository: ${url}`,
      );
    return { repository: target.path, slug };
  }
  const repository = join(system.cacheDirectory, ...target.slug.split("/"));
  if (existsSync(join(repository, ".git"))) {
    git(system, repository, [
      "fetch",
      "--quiet",
      "--tags",
      "--force",
      "--prune",
      "--prune-tags",
      "origin",
    ]);
    git(system, repository, ["remote", "set-head", "origin", "--auto"]);
  } else {
    mkdirSync(dirname(repository), { recursive: true });
    const url = `https://github.com/${target.slug}.git`;
    exec(system, "git", [
      "clone",
      "--quiet",
      "--filter=blob:none",
      url,
      repository,
    ]);
  }
  return { repository, slug: target.slug };
}

export function hasRef(
  system: System,
  repository: string,
  ref: string,
): boolean {
  return (
    runGit(system, repository, ["rev-parse", "--verify", "--quiet", ref])
      .status === 0
  );
}

/** The default branch of a checkout, which origin/HEAD names. */
export function resolveRevision(
  system: System,
  { repository }: Checkout,
): Revision {
  const result = runGit(system, repository, [
    "symbolic-ref",
    "--short",
    "refs/remotes/origin/HEAD",
  ]);
  const branch = result.stdout.trim().replace(/^origin\//, "");
  if (result.status !== 0 || branch === "") {
    throw new Error(
      `${repository} has no origin/HEAD. Run git remote set-head origin --auto there.`,
    );
  }
  return { branch, name: `refs/remotes/origin/${branch}` };
}

/** Whether a commit is an ancestor of, or equal to, another commit of the checkout. */
export function isAncestor(
  system: System,
  repository: string,
  ancestor: string,
  descendant: string,
): boolean {
  return (
    runGit(system, repository, [
      "merge-base",
      "--is-ancestor",
      ancestor,
      descendant,
    ]).status === 0
  );
}
