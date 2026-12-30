import { posix } from "node:path";
import { withoutReverts } from "./commit-levels.ts";
import type { Manifest, PackageSource } from "./plan-types.ts";
import { compareCore } from "./version.ts";
import type { System } from "./system.ts";
import {
  type Checkout,
  type Place,
  type Revision,
  git,
  isAncestor,
} from "./git-checkout.ts";
import {
  packedVersion,
  parseManifest,
  readConfigPins,
  readManifest,
  readRequirements,
} from "./git-manifests.ts";
import {
  cycleNotes,
  hasCommit,
  logFormat,
  parseCommits,
  readTagName,
  tagPattern,
  titleExplained,
} from "./git-history.ts";

/** The highest release tag at or below the version of the manifest, among the tags merged into the revision. */
function readStableTag(
  system: System,
  repository: string,
  revision: string,
  tagName: string,
  manifest: Manifest,
): { version: string; tag: string } | null {
  const pattern = tagPattern(tagName);
  let stable: { version: string; tag: string } | null = null;
  const higher: string[] = [];
  for (const tag of git(system, repository, [
    "tag",
    "--merged",
    revision,
  ]).split("\n")) {
    const version = pattern.exec(tag.trim())?.[1];
    if (version === undefined) continue;
    if (compareCore(version, manifest.version) > 0) higher.push(tag.trim());
    else if (stable === null || compareCore(version, stable.version) > 0)
      stable = { version, tag: tag.trim() };
  }
  if (stable === null && higher.length > 0) {
    throw new Error(
      `${manifest.name} has no release tag at or below ${manifest.version}, the version of its package.json on the default branch, only the higher tags ${higher.sort().join(", ")}. Tag the release that version names, then plan again.`,
    );
  }
  return stable;
}

/**
 * Reads one package at the default branch: its manifest, its last stable tag, the commits since that tag and the
 * commits of the tasks the pull requests merged since that tag carried. Both hold the commits to the outside files the
 * manifest's `packedFrom` names. Both leave out the `nested` directories, which hold other listed packages, and each
 * commit that reverts another of the range, with the one it reverts and the tasks of their pull requests. The squash
 * commit of a pull request whose own tasks hold a reverted commit that asks for at least the level of its title, such
 * as a squash titled from every commit of its branch, counts through its remaining tasks, not its title. With no merged
 * pull request known, the notes are the commits.
 */
export function readSource(
  system: System,
  from: Checkout,
  { branch, name: revision }: Revision,
  place: Place,
): PackageSource {
  const { directory, nested, siblings, merged } = place;
  const { repository } = from;
  const where = `${from.slug}:${posix.join(directory, "package.json")}`;
  const manifestText = git(system, repository, [
    "show",
    `${revision}:${posix.join(directory, "package.json")}`,
  ]);
  const manifest = parseManifest(manifestText, where);
  const tagName = readTagName(system, repository, revision, directory);
  const stable = readStableTag(system, repository, revision, tagName, manifest);
  const tag = stable === null ? null : `refs/tags/${stable.tag}`;
  const stableManifest =
    tag === null
      ? null
      : readManifest(
          system,
          repository,
          tag,
          directory,
          `${where} at ${stable?.tag}`,
        );
  const stableSiblings = Object.fromEntries(
    siblings.flatMap((inner) =>
      tag === null ? [] : packedVersion(system, repository, tag, inner),
    ),
  );
  const head = git(system, repository, [
    "rev-parse",
    "--verify",
    `${revision}^{commit}`,
  ]).trim();
  const paths = [
    directory,
    ...(manifest.packedFrom ?? []).map((path) => posix.join(directory, path)),
    ...nested.map((inner) => `:(exclude)${inner}`),
  ];
  const shipped = merged
    .filter(
      (pull) =>
        tag !== null &&
        isAncestor(system, repository, pull.mergeCommit, tag) &&
        hasCommit(system, repository, pull.head),
    )
    .map((pull) => pull.head);
  const log = parseCommits(
    git(system, repository, [
      "log",
      logFormat,
      revision,
      "--not",
      ...(tag === null ? [] : [tag]),
      ...shipped,
      "--",
      ...paths,
    ]),
    from.slug,
  );
  const kept = withoutReverts(log);
  const cancelled = new Set(
    log.filter((commit) => !kept.includes(commit)).map((commit) => commit.sha),
  );
  const cycle =
    merged.length === 0
      ? null
      : cycleNotes(
          system,
          from,
          { head, tag, paths, shipped },
          merged,
          cancelled,
        );
  const commits =
    cycle === null
      ? kept
      : kept.filter(
          (commit) =>
            !titleExplained(commit, cycle.explained.get(commit.sha) ?? []),
        );
  const notes = cycle === null ? kept : cycle.notes;
  const requirements = readRequirements(
    system,
    repository,
    revision,
    place,
    manifest.name,
  );
  const stableRequirements = readRequirements(
    system,
    repository,
    tag,
    place,
    manifest.name,
  );
  const configPins = readConfigPins(system, repository, revision, place);
  return {
    slug: from.slug,
    directory,
    branch,
    head,
    tagName,
    manifest,
    stable: stable?.version ?? null,
    stableManifest,
    stableSiblings,
    requirements,
    stableRequirements,
    configPins,
    commits,
    notes,
  };
}
