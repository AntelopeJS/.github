import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDependencyRanges } from "@antelopejs/tooling-configs/guardrails/dependency-ranges";
import {
  type Upgrade,
  applyPackageRules,
  config,
  getRangeStrategy,
  npm,
  rules,
  testStack,
} from "../helpers/renovate-engine.ts";

test("Renovate leaves an exact preview pin of an AntelopeJS manifest to the release train, as the exact release it would write fails dependency:ranges", async () => {
  const frontend = {
    repository: "AntelopeJS/dms",
    manager: "npm",
    depName: "@antelopejs/dms-frontend",
    currentVersion: "0.11.16-next.359.g17b154c",
    updateType: "patch",
    packageFile: "packages/dms/frontend-vue/package.json",
  };
  assert.equal(
    (await rules({ ...frontend, currentValue: "0.11.16-next.359.g17b154c" }))
      .enabled,
    false,
    "AntelopeJS/dms#1374",
  );
  assert.equal(
    (await rules({ ...frontend, currentValue: ">=0.11.16 <0.12.0" })).enabled,
    true,
    "a compound range",
  );
  assert.equal(
    (
      await rules({
        ...frontend,
        currentValue: "~0.11.16",
        currentVersion: "0.11.16",
      })
    ).enabled,
    true,
    "a tilde",
  );
  assert.equal(
    (
      await rules({
        ...frontend,
        depName: "vue",
        currentValue: "3.5.0-next.1.gabc1234",
      })
    ).enabled,
    true,
    "a third-party pin",
  );
  const stack = {
    ...testStack,
    currentVersion: "1.2.1-next.4.g0a1b2c3",
    currentValue: "1.2.1-next.4.g0a1b2c3",
    updateType: "patch",
  };
  assert.equal(
    (await rules(stack)).enabled,
    true,
    "a test stack pins exact releases",
  );
});

interface Release {
  floor: string;
  preview: string;
  nextMinor: string;
  nextMajor: string;
  updates: Record<string, string>;
}
const releases: Release[] = [
  {
    floor: "0.11.16",
    preview: "0.11.16-next.359.g17b154c",
    nextMinor: "0.12.0",
    nextMajor: "1.0.0",
    updates: { patch: "0.11.17", minor: "0.12.0", major: "1.0.0" },
  },
  {
    floor: "1.2.3",
    preview: "1.2.3-next.4.g0a1b2c3",
    nextMinor: "1.3.0",
    nextMajor: "2.0.0",
    updates: { patch: "1.2.4", minor: "1.3.0", major: "2.0.0" },
  },
];
const fields = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

/** Every spelling of a range a manifest may hold on `release`. */
const specsOn = ({
  floor,
  preview,
  nextMinor,
  nextMajor,
}: Release): string[] => [
  floor,
  preview,
  `~${floor}`,
  `^${floor}`,
  `>=${floor} <${nextMinor}`,
  `>=${floor} <${nextMajor}`,
  floor.replace(/\.\d+$/, ".x"),
  "*",
];

/** Whether `dependency:ranges` accepts `spec` on `depName`. */
const accepted = (spec: string, depName = "@antelopejs/dms"): boolean =>
  checkDependencyRanges({ dependencies: { [depName]: spec } }).length === 0;

/** One update Renovate may open: a manifest field of `depName` holding `currentValue`, moving to `newVersion`. */
interface Replay extends Upgrade {
  depType: string;
  currentValue: string;
  newVersion: string;
}

/** Each update of each range the check accepts on a field it reads, which is every range a checked repository holds when Renovate runs. */
const replays: Replay[] = releases.flatMap((release) =>
  specsOn(release)
    .filter((spec) => accepted(spec))
    .flatMap((currentValue) =>
      ["@antelopejs/dms", "@antelopejs/interface-core"].flatMap((depName) =>
        fields.flatMap((depType) =>
          Object.entries(release.updates).map(([updateType, newVersion]) => ({
            repository: "AntelopeJS/dms",
            manager: "npm",
            depName,
            depType,
            currentValue,
            currentVersion:
              currentValue === release.preview
                ? release.preview
                : release.floor,
            updateType,
            newVersion,
            packageFile: "package.json",
          })),
        ),
      ),
    ),
);

/** What Renovate writes over `replay`'s range, `undefined` when the preset disables the update or the range stays. */
async function written(replay: Replay): Promise<string | undefined> {
  const result = await applyPackageRules(
    { ...config, ...replay, packageName: replay.depName },
    "pre-lookup",
  );
  if (result.enabled === false) return undefined;
  const rangeStrategy = getRangeStrategy({
    ...result,
    depType: replay.depType,
    currentValue: replay.currentValue,
  });
  const value = npm.getNewValue({ ...replay, rangeStrategy });
  return value === null || value === replay.currentValue ? undefined : value;
}

test("whatever range an AntelopeJS manifest holds that dependency:ranges accepts, Renovate leaves it alone or writes a range the check accepts", async () => {
  const rejected: string[] = [];
  const bumped: string[] = [];
  for (const replay of replays) {
    const value = await written(replay);
    if (value === undefined) continue;
    bumped.push(replay.currentValue);
    if (!accepted(value, replay.depName))
      rejected.push(
        `${replay.depType} ${replay.depName} ${replay.currentValue} -> ${replay.newVersion} writes ${value}`,
      );
  }
  assert.ok(
    bumped.includes("~0.11.16") && bumped.includes("~1.2.3"),
    "the replay reaches a tilde that Renovate bumps",
  );
  assert.deepEqual(rejected, []);
});
