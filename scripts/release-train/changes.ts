import { floorOf } from "./floors.ts";
import type { DependencyField, PackageSource } from "./plan-types.ts";
import { admits, compareCore, isPreviewSpec } from "./version.ts";

const runtimeFields: readonly DependencyField[] = [
  "dependencies",
  "peerDependencies",
  "optionalDependencies",
];

/** A change to the runtime dependencies since the stable tag, which is major when the new range leaves the caret range of the old floor. */
export interface DependencyChange {
  line: string;
  major: boolean;
}

function movesMajor(from: string, to: string): boolean {
  const [before, after] = [floorOf(from), floorOf(to)];
  return (
    before !== null &&
    after !== null &&
    compareCore(after, before) > 0 &&
    !admits("^", before, after)
  );
}

/**
 * The changes of the runtime dependency specs since the stable tag, which npm published. A preview pin that
 * `ranges` resolves counts as the range the release publishes for it: it shows only when that range is a new major,
 * and a pin that is new shows nothing.
 */
export function dependencyChanges(
  source: PackageSource,
  ranges: Record<string, string>,
): DependencyChange[] {
  const { stableManifest: stable } = source;
  if (stable === null) return [];
  return runtimeFields.flatMap((field) => {
    const before = stable[field] ?? {};
    const after = source.manifest[field] ?? {};
    return [
      ...new Set([...Object.keys(before), ...Object.keys(after)]),
    ].flatMap((name): DependencyChange[] => {
      const from = before[name];
      const pinned =
        Object.hasOwn(ranges, name) && isPreviewSpec(after[name] ?? "");
      const to = pinned ? ranges[name] : after[name];
      if (from === to) return [];
      if (from === undefined)
        return pinned
          ? []
          : [{ line: `adds ${field} ${name}@${to}`, major: false }];
      if (to === undefined)
        return [{ line: `removes ${field} ${name}@${from}`, major: false }];
      if (movesMajor(from, to))
        return [
          {
            line: `moves ${field} ${name} ${from} -> ${to}, a new major`,
            major: true,
          },
        ];
      return pinned
        ? []
        : [{ line: `moves ${field} ${name} ${from} -> ${to}`, major: false }];
    });
  });
}

/** The line of a raised `engines.node` floor since the stable tag, which counts a missing stable spec as a floor of 0.0.0. */
export function nodeFloors(source: PackageSource): string[] {
  const to = source.manifest.engines?.node;
  const from = source.stableManifest?.engines?.node;
  if (source.stableManifest === null || to === undefined) return [];
  const [after, before] = [
    floorOf(to),
    from === undefined ? "0.0.0" : floorOf(from),
  ];
  if (after === null || before === null || compareCore(after, before) <= 0)
    return [];
  return [
    from === undefined
      ? `adds an engines floor on node at ${after} (${to})`
      : `raises the engines floor on node from ${before} to ${after} (${from} -> ${to})`,
  ];
}
