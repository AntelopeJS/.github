import type { Commit, Reverted } from "./plan-types.ts";
import { type Level } from "./version.ts";

export const headerPattern = /^([a-z]+)(?:\(([^()]*)\))?(!)?: (\S.*)$/;
export const breakingFooterPattern = /^BREAKING[ -]CHANGE:/m;
export const revertedCommitPattern =
  /^This reverts commit ([0-9a-f]{7,40})\b/gm;
export const revertedPullPattern = /^Reverts ([\w.-]+\/[\w.-]+)#(\d+)\s*$/gm;
export const patchTypes = new Set([
  "feat",
  "fix",
  "perf",
  "refactor",
  "types",
  "revert",
]);

export interface Header {
  type: string;
  scope: string;
  breaking: boolean;
  description: string;
}

export function parseHeader(subject: string): Header | null {
  const match = headerPattern.exec(subject);
  if (match === null) return null;
  return {
    type: match[1] ?? "",
    scope: match[2] ?? "",
    breaking: match[3] === "!",
    description: match[4] ?? "",
  };
}

/** The release level a commit message asks for, or null when it asks for none. */
export function commitLevel(subject: string, body: string): Level | null {
  const header = parseHeader(subject);
  if (header === null) return null;
  if (header.breaking || breakingFooterPattern.test(body)) return "minor";
  return patchTypes.has(header.type) ? "patch" : null;
}

/**
 * The commits a commit message of the repository `slug` says it reverts: each `This reverts commit <sha>` line,
 * and each `Reverts <owner>/<repo>#<n>` line that names a pull request of that repository.
 */
export function revertedCommits(body: string, slug: string): Reverted[] {
  const pulls = [...body.matchAll(revertedPullPattern)]
    .filter((match) => match[1]?.toLowerCase() === slug.toLowerCase())
    .map((match) => ({ pull: Number(match[2]) }));
  return [
    ...[...body.matchAll(revertedCommitPattern)].map((match) => ({
      sha: match[1] ?? "",
    })),
    ...pulls,
  ];
}

export function names(commit: Commit, reverted: Reverted): boolean {
  return "sha" in reverted
    ? commit.sha.startsWith(reverted.sha)
    : commit.subject.endsWith(` (#${reverted.pull})`);
}

/**
 * The commits less each one that reverts others of them, and the ones it reverts. The commits run newest
 * first, as git log lists them, so a revert that a later commit reverts cancels nothing.
 */
export function withoutReverts(commits: readonly Commit[]): Commit[] {
  const cancelled = new Set<string>();
  commits.forEach((commit, index) => {
    if (cancelled.has(commit.sha)) return;
    const targets = commits
      .slice(index + 1)
      .filter(
        (older) =>
          !cancelled.has(older.sha) &&
          commit.reverts.some((reverted) => names(older, reverted)),
      );
    if (targets.length > 0)
      [commit, ...targets].forEach((reverting) => cancelled.add(reverting.sha));
  });
  return commits.filter((commit) => !cancelled.has(commit.sha));
}

/** The highest level the commits ask for, or null when none asks for one. */
export function highestLevel(commits: readonly Commit[]): Level | null {
  if (commits.some((commit) => commit.level === "minor")) return "minor";
  if (commits.some((commit) => commit.level === "patch")) return "patch";
  return null;
}
