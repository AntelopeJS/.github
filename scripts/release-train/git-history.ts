import {
  hasRef,
  isAncestor,
  type Checkout,
  type MergedPull,
} from "./git-checkout.ts";
import { posix } from "node:path";
import {
  commitLevel,
  highestLevel,
  revertedCommits,
  withoutReverts,
} from "./commit-levels.ts";
import { type Commit } from "./plan-types.ts";
import { isJsonObject, isString, readJson } from "./json.ts";
import { exec, type System } from "./system.ts";

export const releaseSubjectPattern =
  /^(?:(?:chore\(release\)|release): |fix\(deps\): depend on the stable )/;
export function readTagName(
  system: System,
  repository: string,
  revision: string,
  directory: string,
): string {
  const file = posix.join(directory, ".release-it.json");
  const listed = exec(system, "git", [
    "-C",
    repository,
    "ls-tree",
    "--name-only",
    revision,
    "--",
    file,
  ]).trim();
  let tagName = "v${version}";
  if (listed !== "") {
    const config = readJson(
      exec(system, "git", ["-C", repository, "show", `${revision}:${file}`]),
    );
    const git = isJsonObject(config) ? config.git : undefined;
    if (isJsonObject(git) && isString(git.tagName)) tagName = git.tagName;
  }
  const parts = tagName.split("${version}");
  if (parts.length !== 2 || parts.some((part) => part.includes("${"))) {
    throw new Error(
      `${repository}/${file} has a git.tagName the train cannot read: ${tagName}`,
    );
  }
  return tagName;
}

export function tagPattern(tagName: string): RegExp {
  const parts = tagName.split("${version}");
  const escaped = parts.map((part) =>
    part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  return new RegExp(`^${escaped[0]}(\\d+\\.\\d+\\.\\d+)${escaped[1]}$`);
}

export function parseCommits(log: string, slug: string): Commit[] {
  return log
    .split("\x1e")
    .map((record) => record.replace(/^\n/, ""))
    .filter((record) => record !== "")
    .map((record) => {
      const [sha = "", subject = "", body = ""] = record.split("\x1f");
      return {
        sha,
        subject,
        level: commitLevel(subject, body),
        reverts: revertedCommits(body, slug),
      };
    })
    .filter((commit) => !releaseSubjectPattern.test(commit.subject));
}

export const logFormat = "--format=%H%x1f%s%x1f%b%x1e";

/** The status git exits with when it does not know an option, such as `--no-lazy-fetch` before git 2.45. */
const gitUsageStatus = 129;

export function hasCommit(
  system: System,
  repository: string,
  sha: string,
): boolean {
  const { status, stderr } = system.run("git", [
    "-C",
    repository,
    "--no-lazy-fetch",
    "cat-file",
    "-e",
    `${sha}^{commit}`,
  ]);
  if (status === gitUsageStatus) {
    throw new Error(
      `The plan cannot read the commits of the cycle with this git: it needs git 2.45 or later.\n${stderr.trim()}`,
    );
  }
  return status === 0;
}

export function branchHolds(
  system: System,
  slug: string,
  sha: string,
  branch: string,
): boolean {
  const path = `repos/${slug}/compare/${sha}...${branch.replace(/[%#?]/g, encodeURIComponent)}`;
  const result = system.run("gh", ["api", path, "--jq", ".status"]);
  if (result.status !== 0) {
    if (/\bHTTP 404\b/.test(`${result.stderr}\n${result.stdout}`)) return false;
    throw new Error(
      `gh api ${path} failed, so the plan cannot tell whether ${branch} holds commit ${sha.slice(0, 7)}\n${result.stderr.trim()}`,
    );
  }
  const status = result.stdout.trim();
  return status === "ahead" || status === "identical";
}

/** The commits of a package from its last stable tag to the head of the default branch. */
export interface Range {
  head: string;
  tag: string | null;
  paths: readonly string[];
  /** The heads of the pull requests merged before the tag, whose commits shipped in it. */
  shipped: readonly string[];
}

/** The notes of a release cycle, and the reverted commits that explain each squash commit. */
export interface Cycle {
  notes: Commit[];
  explained: Map<string, Commit[]>;
}

export function cycleNotes(
  system: System,
  { slug, repository }: Checkout,
  range: Range,
  merged: readonly MergedPull[],
  cancelled: ReadonlySet<string>,
): Cycle {
  const { head, tag, paths, shipped } = range;
  const landed = merged.filter((pull) =>
    isAncestor(system, repository, pull.mergeCommit, head),
  );
  const released = (pull: MergedPull): boolean =>
    tag !== null && isAncestor(system, repository, pull.mergeCommit, tag);
  const present = (pull: MergedPull): boolean =>
    hasCommit(system, repository, pull.head);
  const stale = landed.find(
    (pull) =>
      !released(pull) &&
      !present(pull) &&
      pull.branch !== "" &&
      hasRef(system, repository, `refs/remotes/origin/${pull.branch}`) &&
      branchHolds(system, slug, pull.head, pull.branch),
  );
  if (stale !== undefined) {
    throw new Error(
      `${repository} lacks commit ${stale.head.slice(0, 7)}, the head of pull request #${stale.number} from ${stale.branch}, so its origin/${stale.branch} is stale. Run git fetch origin there, then plan again.`,
    );
  }
  const current = landed.filter((pull) => !released(pull) && present(pull));
  const include = [head, ...current.map((pull) => pull.head)];
  const exclude = [...(tag === null ? [] : [tag]), ...shipped];
  const log = exec(system, "git", [
    "-C",
    repository,
    "log",
    "--no-merges",
    logFormat,
    ...include,
    "--not",
    ...exclude,
    "--",
    ...paths,
  ]);
  const tasks = current
    .filter((pull) => cancelled.has(pull.mergeCommit))
    .flatMap((pull) => {
      const earlier = current
        .filter(
          (other) =>
            other !== pull &&
            isAncestor(system, repository, other.mergeCommit, pull.mergeCommit),
        )
        .map((other) => other.head);
      return exec(system, "git", [
        "-C",
        repository,
        "rev-list",
        pull.head,
        "--not",
        head,
        ...exclude,
        ...earlier,
      ]).split("\n");
    });
  const replaced = new Set([
    ...current.map((pull) => pull.mergeCommit),
    ...cancelled,
    ...tasks,
  ]);
  const read = parseCommits(log, slug).filter(
    (commit) => !replaced.has(commit.sha),
  );
  const notes = withoutReverts(read);
  const reverted = new Map(
    read
      .filter((commit) => !notes.includes(commit))
      .map((commit) => [commit.sha, commit]),
  );
  const explained = new Map(
    current
      .filter((pull) => reverted.size > 0 && !cancelled.has(pull.mergeCommit))
      .map((pull): [string, Commit[]] => [
        pull.mergeCommit,
        exec(system, "git", [
          "-C",
          repository,
          "rev-list",
          pull.head,
          "--not",
          `${pull.mergeCommit}^`,
          ...exclude,
        ])
          .split("\n")
          .flatMap((sha) => reverted.get(sha) ?? []),
      ]),
  );
  return { notes, explained };
}

export function titleExplained(
  squash: Commit,
  reverted: readonly Commit[],
): boolean {
  const level = highestLevel(reverted);
  return level !== null && (level === "minor" || squash.level !== "minor");
}
