import { type Requirement } from "./floors.ts";
import { type Level } from "./version.ts";

/** One commit since the last stable tag, with the release level it asks for. */
export interface Commit {
  sha: string;
  subject: string;
  level: Level | null;
  /** The commits this commit's message says it reverts. */
  reverts: readonly Reverted[];
}

/** A commit a revert names: by full or abbreviated SHA, or by the number of the pull request whose squash commit it is. */
export type Reverted = { sha: string } | { pull: number };

/** Where a dependency must hold a preview's commit: at its planned head, or at its last stable tag. */
export type Holder = "head" | "stable";

/** The four `package.json` fields that hold dependency specs. */
export const dependencyFields = [
  "dependencies",
  "peerDependencies",
  "optionalDependencies",
  "devDependencies",
] as const;

/** One of the four dependency fields of a `package.json`. */
export type DependencyField = (typeof dependencyFields)[number];

/** The part of a `package.json` the release train reads. */
export type Manifest = {
  name: string;
  version: string;
  engines?: { node?: string };
  /** The files and directories outside the package directory that its `prepack` copies into the tarball, as paths from that directory. */
  packedFrom?: string[];
} & Partial<Record<DependencyField, Record<string, string>>>;

/** A module source of an `antelope.config.ts` or `antelope.test.ts` that loads a preview, such as a playground's. */
export interface ConfigPin {
  /** The config's path from the package directory. */
  file: string;
  name: string;
  spec: string;
}

/** What the IO layer reads from one checkout at its default branch, which holds every stable tag. */
export interface PackageSource {
  slug: string;
  directory: string;
  branch: string;
  head: string;
  /** The `git.tagName` of `.release-it.json`, such as `v${version}`. */
  tagName: string;
  manifest: Manifest;
  stable: string | null;
  /** The manifest at the stable tag, which npm published, or null when there is no stable tag or the tag has no `package.json` in the directory. */
  stableManifest: Manifest | null;
  /** The version of each other listed package of the same checkout at the stable tag, by name, which `pnpm pack` wrote for a `workspace:` spec on it. */
  stableSiblings: Record<string, string>;
  /** The ranges the `package.json` files under the directory declare on other `@antelopejs` packages at the head. */
  requirements: Requirement[];
  /** The same ranges at the stable tag, or none when there is no stable tag. */
  stableRequirements: Requirement[];
  /** The previews the `antelope.config.ts` files under the directory load at the head. */
  configPins: ConfigPin[];
  /** The commits on the default branch since the stable tag. */
  commits: Commit[];
  /** The commits of the tasks this release ships, read from the heads of the pull requests merged since the stable tag. */
  notes: Commit[];
}

/** A preview pin npm does not install that a release keeps, with the reason it cannot move to a stable range. */
export interface KeptPin {
  /** `devDependency`, or the path of the `antelope.config.ts` or `antelope.test.ts` that loads it. */
  where: string;
  name: string;
  spec: string;
  reason: string;
}

/** A `workspace:` spec on a sibling of the same repository, with the registry range `pnpm pack` writes for it. */
export interface Sibling {
  name: string;
  spec: string;
  range: string;
}

/** The release decision for one package. */
export type Entry =
  | {
      status: "release";
      source: PackageSource;
      from: string | null;
      to: string;
      level: Level;
      reasons: string[];
      ranges: Record<string, string>;
      kept: KeptPin[];
      siblings: Sibling[];
    }
  | {
      /** Only preview pins npm does not install moved to a stable range: a commit rewrites them, and nothing is published. */
      status: "repin";
      source: PackageSource;
      ranges: Record<string, string>;
    }
  | {
      status: "unchanged";
      source: PackageSource;
      /** Why the commits since the stable tag release nothing, or null when there are none. */
      reason: string | null;
    }
  | { status: "excluded"; source: PackageSource }
  | { status: "refused"; source: PackageSource; reasons: string[] };

/** The entry of a package this plan releases. */
export type Release = Extract<Entry, { status: "release" }>;

/** The entry of a package whose devDependency and config pins this plan rewrites without a release. */
export type Repin = Extract<Entry, { status: "repin" }>;

/** An entry the train dispatches a run of `release.yml` for. */
export type Run = Release | Repin;

/** One release plan: an entry per package, dependencies first. */
export interface Plan {
  ref: string;
  entries: Entry[];
}

/** Inputs of {@link computePlan} besides the sources. */
export interface PlanOptions {
  ref: string;
  exclude: readonly string[];
  /** The packages whose raised requirements release with the dependents that lock the required package. */
  coordinated: readonly string[];
  contains: (name: string, sha: string, holder: Holder) => boolean;
}
