import { dependenciesOf } from "./plan-graph.ts";
import type {
  Entry,
  Manifest,
  PackageSource,
  Plan,
  Run,
} from "./plan-types.ts";
import { isPreviewSpec } from "./version.ts";

export function location(source: PackageSource): string {
  const place =
    source.directory === "."
      ? source.slug
      : `${source.slug}:${source.directory}`;
  return `${place}@${source.head.slice(0, 7)}`;
}

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function previewSpecs(manifest: Manifest, name: string): string[] {
  const specs = dependenciesOf(manifest)
    .filter(
      (dependency) =>
        dependency.name === name && isPreviewSpec(dependency.spec),
    )
    .map((dependency) => dependency.spec);
  return [...new Set(specs)];
}

export function rangeLines(entry: Run): string[] {
  const { manifest, configPins } = entry.source;
  return Object.entries(entry.ranges).flatMap(([name, range]) => {
    const specs = previewSpecs(manifest, name);
    if (specs.length > 0)
      return specs.map((spec) => `     ${name} ${spec} -> ${range}`);
    return configPins
      .filter((pin) => pin.name === name)
      .map((pin) => `     ${name} ${pin.spec} -> ${range} in ${pin.file}`);
  });
}

export function renderEntry(entry: Entry, position: number): string[] {
  const { manifest } = entry.source;
  if (entry.status === "refused") {
    return [
      `${position}. ${manifest.name} refused  ${location(entry.source)}`,
      ...entry.reasons.map((reason) => `     ${reason}`),
    ];
  }
  if (entry.status === "repin") {
    return [
      `${position}. ${manifest.name} repins previews, publishes nothing  ${location(entry.source)}`,
      ...rangeLines(entry),
    ];
  }
  if (entry.status !== "release") return [];
  return [
    `${position}. ${manifest.name} ${entry.from ?? "unreleased"} -> ${entry.to} (${entry.level})  ${location(entry.source)}`,
    ...entry.source.notes
      .filter((commit) => commit.level !== null)
      .map((commit) => `     ${commit.subject}`),
    ...entry.reasons.map((reason) => `     ${reason}`),
    ...rangeLines(entry),
    ...entry.siblings.map(
      ({ name, spec, range }) => `     ${name} ${spec} -> ${range}`,
    ),
    ...entry.kept.map(
      ({ where, name, spec, reason }) =>
        `     keeps ${where} ${name}@${spec}, ${reason}`,
    ),
  ];
}

/** The line with each control or text-direction character as `\u{…}`, so a terminal shows it instead of obeying it. */
const visible = (line: string): string =>
  line.replace(
    /[\p{Cc}\p{Bidi_Control}]/gu,
    (character) => `\\u{${character.codePointAt(0)?.toString(16)}}`,
  );

/** Renders a plan as the plain text an operator reads before saying go. */
export function renderPlan(plan: Plan): string {
  const numbered = plan.entries.filter(
    (entry) =>
      entry.status === "release" ||
      entry.status === "repin" ||
      entry.status === "refused",
  );
  const count = (status: Entry["status"]): number =>
    numbered.filter((entry) => entry.status === status).length;
  const counts = [
    count("release") > 0 ? `${count("release")} to release` : "",
    count("repin") > 0 ? `${count("repin")} to repin` : "",
    count("refused") > 0 ? `${count("refused")} refused` : "",
  ].filter(Boolean);
  const header =
    numbered.length === 0
      ? `Release plan from ${plan.ref}, nothing to release`
      : `Release plan from ${plan.ref}, ${plural(numbered.length, "package")}: ${counts.join(", ")}`;
  const names = (status: Entry["status"]): string =>
    plan.entries
      .filter((entry) => entry.status === status)
      .map((entry) => entry.source.manifest.name)
      .join(", ");
  const unchanged = plan.entries
    .filter((entry) => entry.status === "unchanged" && entry.reason === null)
    .map((entry) => entry.source.manifest.name)
    .join(", ");
  const quiet = plan.entries.flatMap((entry) =>
    entry.status === "unchanged" && entry.reason !== null
      ? [`Unchanged: ${entry.source.manifest.name}, ${entry.reason}`]
      : [],
  );
  const excluded = names("excluded");
  return [
    header,
    "",
    ...numbered.flatMap((entry, offset) => renderEntry(entry, offset + 1)),
    ...(unchanged === "" ? [] : [`Unchanged: ${unchanged}`]),
    ...quiet,
    ...(excluded === "" ? [] : [`Not now: ${excluded}`]),
    "",
  ]
    .map(visible)
    .join("\n");
}
