import { dependencyChanges, nodeFloors } from "./changes.ts";
import { raisedFloors } from "./floors.ts";
import {
  admits,
  bumpVersion,
  compareCore,
  isPreviewSpec,
  isRegistrySpec,
  parseVersion,
  stableRange,
  type Level,
} from "./version.ts";
import {
  type Entry,
  type Holder,
  type KeptPin,
  type PackageSource,
  type Plan,
  type PlanOptions,
  type Sibling,
} from "./plan-types.ts";
import { highestLevel, parseHeader } from "./commit-levels.ts";
import { type Dependency, dependenciesOf, releaseOrder } from "./plan-graph.ts";

const commitIdentifierPattern = /^g([0-9a-f]{7,40})$/;
const workspacePrefix = "workspace:";

function series(words: readonly string[]): string {
  return words.length < 2
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

function quietReason(source: PackageSource): string | null {
  const commits = [...source.commits, ...source.notes];
  if (commits.length === 0) return null;
  const types = [
    ...new Set(
      commits.map(
        (commit) => parseHeader(commit.subject)?.type ?? "non-conventional",
      ),
    ),
  ].sort();
  return `only ${series(types)} commits${source.stable === null ? "" : ` since ${source.stable}`}`;
}

interface AwaitedPin {
  dependent: string;
  spec: string;
  sha: string;
}

interface Resolution {
  listed: ReadonlyMap<string, PackageSource>;
  exclude: ReadonlySet<string>;
  /** For each listed package, the runtime preview pins of other listed packages newer than its stable release. */
  awaited: ReadonlyMap<string, readonly AwaitedPin[]>;
  resolved: ReadonlyMap<string, Entry>;
  /** For each listed package whose run would overwrite a pin its sibling cannot move, the reasons that refuse it. */
  blocked: ReadonlyMap<string, readonly string[]>;
  coordinated: ReadonlySet<string>;
  contains: (name: string, sha: string, holder: Holder) => boolean;
}

type PinOutcome = { range: string } | { reason: string };

type VersionOutcome = { version: string } | { reason: string };

type SiblingOutcome =
  | {
      range: string;
      /** The range the stable release packed for the sibling when the version the plan gives it falls outside it, else null. */
      published: string | null;
    }
  | { reason: string };

function packedRange(operator: string, version: string): string {
  return operator === "*" ? version : `${operator}${version}`;
}

/** The version the plan gives a listed sibling: its planned release, or its stable release when it has none. */
function siblingVersion(
  name: string,
  sibling: PackageSource,
  context: Resolution,
): VersionOutcome {
  const planned = context.resolved.get(name);
  if (planned === undefined && !context.exclude.has(name))
    return { reason: "which releases after it" };
  if (planned?.status === "refused") return { reason: "which is refused" };
  const version = planned?.status === "release" ? planned.to : sibling.stable;
  if (version === null) return { reason: "which has no stable release" };
  if (planned?.status !== "release" && sibling.manifest.version !== version) {
    return {
      reason: `whose package.json holds ${sibling.manifest.version}, not its stable ${version}`,
    };
  }
  return { version };
}

function resolveSibling(
  source: PackageSource,
  { field, name, spec }: Dependency,
  context: Resolution,
): SiblingOutcome {
  const range = spec.slice(workspacePrefix.length);
  if (range !== "*" && range !== "^" && range !== "~")
    return { reason: "which is not workspace:*, workspace:^ or workspace:~" };
  const sibling = context.listed.get(name);
  if (sibling === undefined)
    return { reason: "which this train does not list" };
  if (sibling.slug !== source.slug)
    return { reason: `which this train lists from ${sibling.slug}` };
  const outcome = siblingVersion(name, sibling, context);
  if ("reason" in outcome) return outcome;
  const { version } = outcome;
  const stableField = source.stableManifest?.[field];
  const packed =
    stableField !== undefined &&
    Object.hasOwn(stableField, name) &&
    stableField[name] === spec &&
    Object.hasOwn(source.stableSiblings, name)
      ? source.stableSiblings[name]
      : undefined;
  const published =
    packed === undefined || admits(range, packed, version)
      ? null
      : packedRange(range, packed);
  return { range: packedRange(range, version), published };
}

function resolvePin(
  { name, spec }: Pick<Dependency, "name" | "spec">,
  context: Resolution,
): PinOutcome {
  const version = parseVersion(spec);
  if (version === null) return { reason: "which is not an exact version" };
  const sha = commitIdentifierPattern.exec(
    version.prerelease?.split(".").at(-1) ?? "",
  )?.[1];
  if (sha === undefined) return { reason: "which names no commit" };
  const dependency = context.listed.get(name);
  if (dependency === undefined)
    return { reason: "which this train does not list" };
  if (context.exclude.has(name))
    return { reason: "which is not in this release" };
  const planned = context.resolved.get(name);
  if (planned === undefined) return { reason: "which releases after it" };
  if (planned.status === "refused") return { reason: "which is refused" };
  const target = planned.status === "release" ? planned.to : dependency.stable;
  if (target === null) return { reason: "which has no stable release" };
  const base = `${version.major}.${version.minor}.${version.patch}`;
  const older = compareCore(target, base) < 0;
  if (planned.status !== "release") {
    if (context.contains(name, sha, "stable"))
      return { range: stableRange(target) };
    return {
      reason: older
        ? `whose stable ${target} is older than ${base}`
        : `whose stable ${target} does not contain commit ${sha}`,
    };
  }
  if (older) return { reason: `whose stable ${target} is older than ${base}` };
  if (!context.contains(name, sha, "head"))
    return {
      reason: `whose ${dependency.branch} does not contain commit ${sha}`,
    };
  return { range: stableRange(target) };
}

/** What the dependencies of a package resolve to, and why any of them refuses its release. */
interface DependencyResolution {
  refusals: Set<string>;
  ranges: Record<string, string>;
  kept: KeptPin[];
  siblings: Sibling[];
  moves: string[];
  /** Whether a preview pin npm installs moves to a stable range. */
  movesRuntimePin: boolean;
}

function resolveDependencies(
  source: PackageSource,
  context: Resolution,
): DependencyResolution {
  const refusals = new Set<string>();
  const ranges: Record<string, string> = {};
  const kept: KeptPin[] = [];
  const siblings: Sibling[] = [];
  const moves: string[] = [];
  let movesRuntimePin = false;
  for (const dependency of dependenciesOf(source.manifest)) {
    const { field, name, spec } = dependency;
    if (field !== "devDependencies" && spec.startsWith(workspacePrefix)) {
      const outcome = resolveSibling(source, dependency, context);
      if ("reason" in outcome)
        refusals.add(`depends on ${name}@${spec}, ${outcome.reason}`);
      else {
        siblings.push({ name, spec, range: outcome.range });
        if (outcome.published !== null)
          moves.push(
            `moves ${field} ${name} ${outcome.published} -> ${outcome.range}`,
          );
      }
      continue;
    }
    if (
      field !== "devDependencies" &&
      name !== source.manifest.name &&
      context.listed.get(name)?.slug === source.slug
    ) {
      refusals.add(
        `depends on ${name}@${spec}, a sibling of its workspace it must name as workspace:^`,
      );
      continue;
    }
    if (field !== "devDependencies" && !isRegistrySpec(spec)) {
      refusals.add(
        `depends on ${name}@${spec}, which is not a registry version range`,
      );
      continue;
    }
    if (!isPreviewSpec(spec)) continue;
    const outcome = resolvePin(dependency, context);
    if ("range" in outcome) {
      ranges[name] = outcome.range;
      movesRuntimePin ||= field !== "devDependencies";
    } else if (field === "devDependencies")
      kept.push({ where: "devDependency", name, spec, reason: outcome.reason });
    else refusals.add(`depends on preview ${name}@${spec}, ${outcome.reason}`);
  }
  for (const pin of source.configPins) {
    const outcome = resolvePin(pin, context);
    if ("range" in outcome) ranges[pin.name] = outcome.range;
    else
      kept.push({
        where: pin.file,
        name: pin.name,
        spec: pin.spec,
        reason: outcome.reason,
      });
  }
  return {
    refusals,
    ranges,
    kept: kept.filter(({ name }) => !Object.hasOwn(ranges, name)),
    siblings,
    moves,
    movesRuntimePin,
  };
}

function resolveEntry(source: PackageSource, context: Resolution): Entry {
  const { refusals, ranges, kept, siblings, moves, movesRuntimePin } =
    resolveDependencies(source, context);
  const refused = [
    ...refusals,
    ...(context.blocked.get(source.manifest.name) ?? []),
  ];
  if (refused.length > 0)
    return { status: "refused", source, reasons: refused };

  const asked = highestLevel([...source.commits, ...source.notes]);
  const changes = dependencyChanges(source, ranges);
  const node = nodeFloors(source);
  const raised = raisedFloors(source, ranges);
  const reasons = [
    ...changes
      .filter(({ major }) => major || asked === null)
      .map(({ line }) => line),
    ...node,
  ];
  if (asked === null) {
    const name = source.manifest.name;
    const held = (context.awaited.get(name) ?? []).filter(({ sha }) =>
      context.contains(name, sha, "head"),
    );
    reasons.push(
      ...moves,
      ...new Set(
        held.map(
          ({ dependent, spec }) => `${dependent} pins the preview ${spec}`,
        ),
      ),
    );
    if (movesRuntimePin) reasons.push("replaces preview pins");
  }
  reasons.push(...raised.map(({ line }) => line));
  if (asked === null && reasons.length === 0) {
    return Object.keys(ranges).length === 0
      ? { status: "unchanged", source, reason: quietReason(source) }
      : { status: "repin", source, ranges };
  }
  const breaking = raised.flatMap(({ refusal }) => refusal ?? []);
  if (breaking.length > 0 && !context.coordinated.has(source.manifest.name))
    return { status: "refused", source, reasons: breaking };
  const level: Level =
    changes.some(({ major }) => major) || node.length > 0 || raised.length > 0
      ? "minor"
      : (asked ?? "patch");
  const to =
    source.stable === null
      ? source.manifest.version.replace(/-.*$/, "")
      : bumpVersion(source.stable, level);
  return {
    status: "release",
    source,
    from: source.stable,
    to,
    level,
    reasons,
    ranges,
    kept,
    siblings,
  };
}

function awaitedPins(
  sources: readonly PackageSource[],
  listed: ReadonlyMap<string, PackageSource>,
  exclude: ReadonlySet<string>,
): Map<string, AwaitedPin[]> {
  const awaited = new Map<string, AwaitedPin[]>();
  for (const source of sources) {
    if (exclude.has(source.manifest.name)) continue;
    for (const { field, name, spec } of dependenciesOf(source.manifest)) {
      const dependency = listed.get(name);
      const version = parseVersion(spec);
      const sha = commitIdentifierPattern.exec(
        version?.prerelease?.split(".").at(-1) ?? "",
      )?.[1];
      if (
        field === "devDependencies" ||
        dependency === undefined ||
        name === source.manifest.name ||
        version === null ||
        sha === undefined
      )
        continue;
      if (dependency.commits.length === 0 && dependency.notes.length === 0)
        continue;
      const base = `${version.major}.${version.minor}.${version.patch}`;
      if (
        dependency.stable !== null &&
        compareCore(base, dependency.stable) <= 0
      )
        continue;
      awaited.set(name, [
        ...(awaited.get(name) ?? []),
        { dependent: source.manifest.name, spec, sha },
      ]);
    }
  }
  return awaited;
}

/**
 * The pins npm installs that the run of an entry would overwrite though the plan cannot move them. A run moves each
 * preview pin of its ranges in every manifest of its repository, so the next plan would no longer refuse the sibling.
 */
function overwrittenPins(
  entry: Entry,
  sources: readonly PackageSource[],
  context: Resolution,
): string[] {
  if (entry.status !== "release" && entry.status !== "repin") return [];
  const { slug, manifest } = entry.source;
  return sources
    .filter((other) => other.slug === slug && other.manifest !== manifest)
    .flatMap((other) =>
      dependenciesOf(other.manifest).flatMap((dependency) => {
        const { field, name, spec } = dependency;
        if (
          field === "devDependencies" ||
          !isPreviewSpec(spec) ||
          !Object.hasOwn(entry.ranges, name)
        )
          return [];
        const outcome = resolvePin(dependency, context);
        return "reason" in outcome
          ? [
              `moves each pin on ${name} in ${slug}, but ${other.manifest.name} pins ${spec}, ${outcome.reason}`,
            ]
          : [];
      }),
    );
}

/** Computes the release plan of the sources: one entry per package, dependencies first. */
export function computePlan(
  sources: readonly PackageSource[],
  options: PlanOptions,
): Plan {
  const blocked = new Map<string, readonly string[]>();
  for (;;) {
    const context = resolveEntries(sources, options, blocked);
    const entries = [...context.resolved.values()];
    const known = blocked.size;
    for (const entry of entries) {
      const reasons = overwrittenPins(entry, sources, context);
      if (reasons.length > 0) blocked.set(entry.source.manifest.name, reasons);
    }
    if (blocked.size === known) return { ref: options.ref, entries };
  }
}

function resolveEntries(
  sources: readonly PackageSource[],
  options: PlanOptions,
  blocked: Resolution["blocked"],
): Resolution {
  const exclude = new Set(options.exclude);
  const resolved = new Map<string, Entry>();
  const listed = new Map(
    sources.map((source) => [source.manifest.name, source]),
  );
  const context: Resolution = {
    listed,
    exclude,
    resolved,
    blocked,
    coordinated: new Set(options.coordinated),
    contains: options.contains,
    awaited: awaitedPins(sources, listed, exclude),
  };
  for (const component of releaseOrder(sources, exclude)) {
    const names = component.map((source) => source.manifest.name);
    for (const source of component) {
      const name = source.manifest.name;
      const entry: Entry = exclude.has(name)
        ? { status: "excluded", source }
        : component.length > 1
          ? {
              status: "refused",
              source,
              reasons: [`is in a dependency cycle between ${names.join(", ")}`],
            }
          : resolveEntry(source, context);
      resolved.set(name, entry);
    }
  }
  return context;
}
