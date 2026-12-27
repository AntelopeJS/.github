import type { PackageSource } from "./plan-types.ts";
import {
  compareCore,
  isPreviewSpec,
  rangeFloor,
  requireVersion,
} from "./version.ts";

/** A `package.json` field whose ranges on other `@antelopejs` packages a consumer must provide. */
export type RequirementField = "engines" | "peerDependencies";

/** The fields a {@link Requirement} comes from. */
export const requirementFields: readonly RequirementField[] = [
  "engines",
  "peerDependencies",
];

/** A range a package.json of a package declares on another `@antelopejs` package, which its consumer must provide. */
export interface Requirement {
  /** The `package.json` relative to the package directory, such as `frontend-vue/package.json`. */
  file: string;
  field: RequirementField;
  name: string;
  spec: string;
}

/** A floor a release raises: the plan line that shows it, and the reason that refuses the release unless it is coordinated, or null when the release breaks no dependent. */
export interface RaisedFloor {
  line: string;
  refusal: string | null;
}

/** A requirement whose floor is higher at the head than at the stable tag, which had none when `before` is null. */
interface Raise {
  requirement: Requirement;
  floor: string;
  before: { spec: string; floor: string } | null;
}

function requirementKey({ file, field, name }: Requirement): string {
  return JSON.stringify([file, field, name]);
}

/** The lowest version a registry range admits, or null when the spec is a preview pin or not a registry range. */
export function floorOf(spec: string): string | null {
  return isPreviewSpec(spec) ? null : rangeFloor(spec);
}

/** The spec the release of a package publishes for a requirement: the range its preview pin moves to, or the spec as it is. */
function publishedSpec(
  { field, name, spec }: Requirement,
  ranges: Record<string, string>,
): string {
  return field === "peerDependencies" &&
    isPreviewSpec(spec) &&
    Object.hasOwn(ranges, name)
    ? ranges[name]
    : spec;
}

function raisedRequirements(
  source: PackageSource,
  ranges: Record<string, string>,
): Raise[] {
  const stable = new Map(
    source.stableRequirements.map((requirement) => [
      requirementKey(requirement),
      requirement.spec,
    ]),
  );
  return source.requirements.flatMap((declared): Raise[] => {
    const requirement = { ...declared, spec: publishedSpec(declared, ranges) };
    const floor = floorOf(requirement.spec);
    const spec = stable.get(requirementKey(requirement));
    if (floor === null) return [];
    if (spec === undefined)
      return floor === "0.0.0" ? [] : [{ requirement, floor, before: null }];
    const before = floorOf(spec);
    return before === null || compareCore(floor, before) <= 0
      ? []
      : [{ requirement, floor, before: { spec, floor: before } }];
  });
}

function raiseLine({
  requirement: { file, field, name, spec },
  floor,
  before,
}: Raise): string {
  if (before === null)
    return `adds ${field === "engines" ? "an" : "a"} ${field} floor on ${name} in ${file} at ${floor} (${spec})`;
  return `raises the ${field} floor on ${name} in ${file} from ${before.floor} to ${floor} (${before.spec} -> ${spec})`;
}

/**
 * The floors a package raises since its stable tag, where a preview pin counts as the range it moves to in `ranges`.
 * A raise plans a minor, which leaves the range of a 0.x
 * dependent and breaks none, so its refusal is null from a 0.x stable version. From 1.0.0 on, the caret range of
 * the stable version admits the minor, and the raise breaks the dependents that lock the required package below the
 * new floor: its refusal tells to release them with it.
 */
export function raisedFloors(
  source: PackageSource,
  ranges: Record<string, string>,
): RaisedFloor[] {
  if (source.stable === null) return [];
  const zero = requireVersion(source.stable).major === 0;
  return raisedRequirements(source, ranges).map((raise) => {
    const line = raiseLine(raise);
    const refusal = `${line}, which breaks the dependents that lock ${raise.requirement.name}: release those dependents with it and plan with --coordinated ${source.manifest.name}`;
    return { line, refusal: zero ? null : refusal };
  });
}
