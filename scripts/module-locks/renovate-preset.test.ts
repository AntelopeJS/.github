import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { checkDependencyRanges } from "@antelopejs/tooling-configs/guardrails/dependency-ranges";
import type { Json } from "../ci-metrics/json.ts";
import { readText } from "./helpers/read.ts";
import { moveOf, parsePull } from "./renovate-sweep.ts";

const modules = process.env.RENOVATE_MODULES ?? "";
assert.ok(
  existsSync(join(modules, "renovate", "package.json")),
  "RENOVATE_MODULES names the node_modules folder that holds renovate 44 and json5",
);

/** The options of a renovate 44 config these tests read. Renovate defaults `groupName` and `minimumReleaseAge` to `null`. */
interface Config {
  schedule?: string[];
  timezone?: string;
  prConcurrentLimit?: number;
  rebaseWhen?: string;
  gitIgnoredAuthors?: string[];
  dependencyDashboard?: { enabled?: boolean };
  dependencyDashboardApproval?: boolean;
  enabled?: boolean;
  automerge?: boolean;
  groupName?: string | null;
  separateMajorMinor?: boolean;
  rangeStrategy?: string;
  minimumReleaseAge?: string | null;
  packageName?: string;
  branchName?: string;
  baseBranch?: string;
  isConflicted?: boolean;
}
interface CustomManager {
  managerFilePatterns: string[];
  matchStrings: string[];
}
interface Preset extends Config {
  customManagers: CustomManager[];
}
interface Upgrade {
  repository: string;
  depType?: string;
  baseBranch?: string;
  manager: string;
  depName: string;
  currentVersion: string;
  currentValue?: string;
  updateType: string;
  packageFile: string;
}

const url = (path: string): string => pathToFileURL(join(modules, path)).href;

/** Imports a module of the renovate checkout under the exports type `T` declares. */
async function load<T>(path: string): Promise<T> {
  const imported: unknown = await import(url(path));
  // SAFETY: each call site names the exports of the renovate 44 or json5 module at that path.
  return imported as T;
}

const { default: JSON5 } = await load<{
  default: { parse: (text: string) => Preset };
}>("json5/lib/index.js");
const { resolveConfigPresets } = await load<{
  resolveConfigPresets: (config: Config) => Promise<{ config: Config }>;
}>("renovate/dist/config/presets/index.js");
const { massageConfig } = await load<{
  massageConfig: (config: Config) => Config;
}>("renovate/dist/config/massage.js");
const { mergeChildConfig } = await load<{
  mergeChildConfig: (parent: Config, child: Config) => Config;
}>("renovate/dist/config/utils.js");
const { getConfig } = await load<{ getConfig: () => Config }>(
  "renovate/dist/config/defaults.js",
);
const { applyPackageRules } = await load<{
  applyPackageRules: (config: Config, stage: string) => Promise<Config>;
}>("renovate/dist/util/package-rules/index.js");
const { getRangeStrategy } = await load<{
  getRangeStrategy: (
    config: Config & { depType: string; currentValue: string },
  ) => string;
}>("renovate/dist/modules/manager/npm/range.js");
const { api: npm } = await load<{
  api: {
    getNewValue: (config: {
      currentValue: string;
      rangeStrategy: string;
      currentVersion: string;
      newVersion: string;
    }) => string | null;
  };
}>("renovate/dist/modules/versioning/npm/index.js");
const { generateBranchName } = await load<{
  generateBranchName: (update: Config) => void;
}>("renovate/dist/workers/repository/updates/branch-name.js");
const { default: platforms } = await load<{ default: Map<string, object> }>(
  "renovate/dist/modules/platform/api.js",
);
const { platformScmImpls } = await load<{
  platformScmImpls: Map<string, new () => object>;
}>("renovate/dist/modules/platform/scm.js");
const { setPlatformApi } = await load<{
  setPlatformApi: (name: string) => void;
}>("renovate/dist/modules/platform/index.js");
const { getPlatformPrOptions } = await load<{
  getPlatformPrOptions: (config: Config) => { usePlatformAutomerge: boolean };
}>("renovate/dist/workers/repository/update/pr/index.js");
const { checkAutoMerge } = await load<{
  checkAutoMerge: (
    pr: { number: number; title: string },
    config: Config,
  ) => Promise<{ automerged: boolean }>;
}>("renovate/dist/workers/repository/update/pr/automerge.js");

const preset = JSON5.parse(
  readText(new URL("../../renovate.json5", import.meta.url)),
);
const config: Config = massageConfig(
  mergeChildConfig(getConfig(), (await resolveConfigPresets(preset)).config),
);

async function lookup(
  upgrade: Upgrade & { datasource: string },
): Promise<string | undefined> {
  const result = await applyPackageRules(
    { ...config, ...upgrade, packageName: upgrade.depName },
    "pre-lookup",
  );
  return result.packageName;
}

async function rules(upgrade: Upgrade): Promise<{
  enabled: boolean;
  groupName?: string;
  automerge: boolean;
  minimumReleaseAge?: string;
}> {
  const result = await applyPackageRules(
    { ...config, ...upgrade, packageName: upgrade.depName },
    "pre-lookup",
  );
  return {
    enabled: result.enabled !== false,
    groupName: result.groupName ?? undefined,
    automerge: result.automerge === true,
    minimumReleaseAge: result.minimumReleaseAge ?? undefined,
  };
}

const testStack = {
  repository: "AntelopeJS/dms-mailing",
  manager: "custom.regex",
  depName: "@antelopejs/dms",
  currentVersion: "1.2.0",
  packageFile: "packages/dms-mailing/src/test/antelope-modules.ts",
};

test("Renovate runs daily in the Brussels night and rebases a branch only on a conflict", () => {
  assert.deepEqual(config.schedule, ["* 0-3 * * *"]);
  assert.equal(config.timezone, "Europe/Brussels");
  assert.equal(config.rebaseWhen, "conflicted");
});

test("Renovate treats a branch that carries a sync commit as edited and leaves it alone", () => {
  assert.deepEqual(config.gitIgnoredAuthors ?? [], []);
});

async function schedule(upgrade: Upgrade): Promise<string[] | undefined> {
  const result = await applyPackageRules(
    { ...config, ...upgrade, packageName: upgrade.depName },
    "pre-lookup",
  );
  return result.schedule;
}

const daily = ["* 0-3 * * *"];
const weekly = ["* 0-3 * * 1"];
const monthly = ["* 0-3 1 * *"];

test("a repository has at most three Renovate pull requests open at once", () => {
  assert.equal(config.prConcurrentLimit, 3);
});

test("third-party patches and minors open on Monday night, majors on the first night of the month, and AntelopeJS updates every night", async () => {
  const npm = {
    repository: "AntelopeJS/dms-media",
    manager: "npm",
    depName: "vue",
    currentVersion: "3.4.0",
    packageFile: "package.json",
  };
  const action = {
    repository: "AntelopeJS/dms-media",
    manager: "github-actions",
    depName: "actions/checkout",
    currentVersion: "v7.0.1",
    packageFile: ".github/workflows/deploy.yml",
  };
  assert.deepEqual(await schedule({ ...npm, updateType: "patch" }), weekly);
  assert.deepEqual(await schedule({ ...npm, updateType: "minor" }), weekly);
  assert.deepEqual(await schedule({ ...npm, updateType: "major" }), monthly);
  assert.deepEqual(await schedule({ ...action, updateType: "major" }), monthly);
  assert.deepEqual(await schedule({ ...action, updateType: "minor" }), daily);
  for (const updateType of ["patch", "minor", "major"]) {
    assert.deepEqual(
      await schedule({ ...testStack, updateType }),
      daily,
      `module ${updateType}`,
    );
    assert.deepEqual(
      await schedule({ ...npm, depName: "@antelopejs/core", updateType }),
      daily,
      `core ${updateType}`,
    );
    for (const depName of ["@antelopejs/tooling-configs", "oxlint"])
      assert.deepEqual(
        await schedule({ ...npm, depName, updateType }),
        daily,
        `${depName} ${updateType}`,
      );
    assert.deepEqual(
      await schedule({
        ...action,
        depName: "AntelopeJS/tooling-configs",
        updateType,
      }),
      daily,
      `tooling-configs action ${updateType}`,
    );
  }
});

test("Renovate never opens a Node.js, pnpm or TypeScript major, which tooling-configs migrates org-wide, but keeps their patches and minors", async () => {
  const runtimes = [
    {
      manager: "nvm",
      depName: "node",
      currentVersion: "24.10.0",
      packageFile: ".nvmrc",
    },
    {
      manager: "npm",
      depName: "node",
      currentVersion: "24.10.0",
      packageFile: "package.json",
    },
    {
      manager: "npm",
      depName: "pnpm",
      currentVersion: "10.20.0",
      packageFile: "package.json",
    },
    {
      manager: "npm",
      depName: "typescript",
      currentVersion: "5.9.3",
      packageFile: "package.json",
    },
  ];
  for (const runtime of runtimes) {
    const upgrade = { repository: "AntelopeJS/dms-media", ...runtime };
    assert.equal(
      (await rules({ ...upgrade, updateType: "major" })).enabled,
      false,
      `${runtime.manager} ${runtime.depName} major`,
    );
    assert.equal(
      (await rules({ ...upgrade, updateType: "minor" })).enabled,
      true,
      `${runtime.manager} ${runtime.depName} minor`,
    );
  }
});

test("Renovate opens no Dependency Dashboard and holds no update for an approval on it", () => {
  assert.equal(config.dependencyDashboard?.enabled, false);
  assert.equal(config.dependencyDashboardApproval, false);
});

test("a patch or minor bump of a test stack module merges through the queue in one AntelopeJS packages pull request", async () => {
  assert.deepEqual(await rules({ ...testStack, updateType: "minor" }), {
    enabled: true,
    groupName: "AntelopeJS packages",
    automerge: true,
    minimumReleaseAge: undefined,
  });
  assert.deepEqual(
    await rules({
      ...testStack,
      updateType: "patch",
      repository: "AntelopeJS/template-dms-demo",
      packageFile: "antelope.config.ts",
    }),
    {
      enabled: true,
      groupName: "AntelopeJS packages",
      automerge: true,
      minimumReleaseAge: undefined,
    },
  );
});

async function branch(upgrade: Upgrade): Promise<string | undefined> {
  const result = await applyPackageRules(
    { ...config, ...upgrade, packageName: upgrade.depName },
    "pre-lookup",
  );
  generateBranchName(result);
  return result.branchName;
}

test("core, the modules and the interfaces the resolver couples arrive in one pull request, whatever their update type", async () => {
  const npm = {
    repository: "AntelopeJS/checkout-com",
    manager: "npm",
    packageFile: "package.json",
  };
  const bumps = [
    {
      depName: "@antelopejs/mongodb",
      currentVersion: "1.8.4",
      updateType: "patch",
    },
    {
      depName: "@antelopejs/interface-database",
      currentVersion: "0.4.1",
      updateType: "patch",
    },
    {
      depName: "@antelopejs/core",
      currentVersion: "1.23.3",
      updateType: "minor",
    },
    {
      depName: "@antelopejs/interface-core",
      currentVersion: "0.5.1",
      updateType: "minor",
    },
    {
      depName: "@antelopejs/core",
      currentVersion: "1.24.8",
      updateType: "major",
    },
  ];
  for (const bump of bumps)
    assert.equal(
      await branch({ ...npm, ...bump }),
      "renovate/antelopejs-packages",
      `${bump.depName} ${bump.updateType}`,
    );
  assert.equal(
    await branch({ ...testStack, updateType: "major" }),
    "renovate/antelopejs-packages",
  );
});

test("every third-party patch and minor of a repository arrives in one pull request, so no sibling edits its lockfile in the merge queue", async () => {
  const npm = {
    repository: "AntelopeJS/brevo-private",
    manager: "npm",
    updateType: "patch",
  };
  const bumps = [
    { depName: "rimraf", currentVersion: "6.1.3", packageFile: "package.json" },
    {
      depName: "oxlint-tsgolint",
      currentVersion: "7.0.2007",
      packageFile: "package.json",
    },
    {
      depName: "dotenv-cli",
      currentVersion: "11.0.0",
      updateType: "minor",
      packageFile: "package.json",
    },
    {
      depName: "vue",
      currentVersion: "0.4.0",
      updateType: "minor",
      packageFile: "frontend/package.json",
    },
  ];
  for (const bump of bumps)
    assert.equal(
      await branch({ ...npm, ...bump }),
      "renovate/non-major-dependencies",
      bump.depName,
    );
});

test("no branch mixes update-lockfile with another range strategy in one package file, so Renovate reuses the branch and keeps the sync's commits", async () => {
  const npm = {
    repository: "AntelopeJS/dms",
    manager: "npm",
    updateType: "minor",
    packageFile: "package.json",
    depType: "devDependencies",
  };
  const bumps = [
    { depName: "rimraf", currentVersion: "6.1.3", currentValue: "^6.1.3" },
    {
      depName: "vue",
      currentVersion: "3.4.0",
      currentValue: "^3.4.0",
      depType: "dependencies",
    },
    {
      depName: "@types/node",
      currentVersion: "24.10.1",
      currentValue: "^24.10.1",
    },
  ];
  const strategies = new Map<string, Set<string>>();
  for (const bump of bumps) {
    const upgrade = { ...npm, ...bump };
    const result = await applyPackageRules(
      { ...config, ...upgrade, packageName: upgrade.depName },
      "pre-lookup",
    );
    generateBranchName(result);
    const branchName = result.branchName ?? "";
    strategies.set(
      branchName,
      (strategies.get(branchName) ?? new Set()).add(
        getRangeStrategy({
          ...result,
          depType: upgrade.depType,
          currentValue: upgrade.currentValue,
        }),
      ),
    );
  }
  assert.deepEqual(
    Object.fromEntries(
      [...strategies].map(([branchName, set]) => [branchName, [...set]]),
    ),
    {
      "renovate/non-major-dependencies": ["update-lockfile"],
      "renovate/node.js-types": ["bump"],
    },
  );
});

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

test("a third-party major keeps its own pull request, so a breaking one holds back no patch", async () => {
  assert.equal(
    (
      await rules({
        repository: "AntelopeJS/brevo-private",
        manager: "npm",
        depName: "rimraf",
        currentVersion: "6.1.3",
        updateType: "major",
        packageFile: "package.json",
      })
    ).groupName,
    undefined,
  );
});

test("a tooling configs major arrives with the linter majors it pins", async () => {
  const npm = {
    repository: "AntelopeJS/interface-core",
    manager: "npm",
    currentVersion: "1.0.0",
    updateType: "major",
    packageFile: "package.json",
  };
  for (const depName of [
    "@antelopejs/tooling-configs",
    "oxfmt",
    "oxlint",
    "@oxlint/plugins",
  ])
    assert.equal(
      await branch({ ...npm, depName }),
      "renovate/antelopejs-tooling-configs",
      depName,
    );
  assert.equal(
    await branch({
      ...npm,
      manager: "github-actions",
      depName: "AntelopeJS/tooling-configs",
      packageFile: ".github/workflows/deploy.yml",
    }),
    "renovate/antelopejs-tooling-configs",
  );
});

test("every update type merges on its own, majors and third-party 0.x minors included", async () => {
  const action = {
    repository: "AntelopeJS/dms-media",
    manager: "github-actions",
    depName: "pnpm/action-setup",
    packageFile: ".github/workflows/deploy.yml",
  };
  const vue = {
    repository: "AntelopeJS/dms-media",
    manager: "npm",
    depName: "vue",
    packageFile: "package.json",
  };
  assert.equal(
    (await rules({ ...testStack, updateType: "major" })).automerge,
    true,
  );
  assert.equal(
    (await rules({ ...vue, currentVersion: "3.4.0", updateType: "major" }))
      .automerge,
    true,
  );
  assert.equal(
    (
      await rules({
        ...action,
        depName: "actions/checkout",
        currentVersion: "v4",
        updateType: "major",
      })
    ).automerge,
    true,
  );
  for (const currentVersion of ["0.4.0", "0.0.3", "1.0.0", "10.2.0"]) {
    assert.equal(
      (await rules({ ...vue, currentVersion, updateType: "minor" })).automerge,
      true,
      currentVersion,
    );
    assert.equal(
      (await rules({ ...vue, currentVersion, updateType: "patch" })).automerge,
      true,
      currentVersion,
    );
  }
  assert.equal(
    (await rules({ ...action, currentVersion: "v0.4.0", updateType: "minor" }))
      .automerge,
    true,
  );
});

test("an @types/node update stays in the major each package declares and bumps that package's own range", async () => {
  const types = {
    repository: "AntelopeJS/api",
    manager: "npm",
    depName: "@types/node",
    currentVersion: "20.17.30",
    packageFile: "playground/package.json",
  };
  const bump = { ...types, updateType: "minor" };
  const minor = await applyPackageRules(
    { ...config, ...bump, packageName: bump.depName },
    "pre-lookup",
  );
  assert.equal(minor.enabled, true);
  assert.equal(minor.rangeStrategy, "bump");
  assert.equal((await rules({ ...types, updateType: "major" })).enabled, false);
});

test("a 0.x minor of an AntelopeJS package or of the tooling configs group merges on its own", async () => {
  assert.equal(
    (
      await rules({
        ...testStack,
        currentVersion: "0.4.0",
        updateType: "minor",
      })
    ).automerge,
    true,
  );
  const npm = {
    repository: "AntelopeJS/interface-core",
    manager: "npm",
    currentVersion: "0.10.6",
    updateType: "minor",
    packageFile: "package.json",
  };
  assert.deepEqual(
    await rules({ ...npm, depName: "@antelopejs/interface-dms" }),
    {
      enabled: true,
      groupName: "AntelopeJS packages",
      automerge: true,
      minimumReleaseAge: undefined,
    },
  );
  for (const depName of [
    "@antelopejs/tooling-configs",
    "oxfmt",
    "oxlint",
    "@oxlint/plugins",
  ]) {
    assert.equal(
      (await rules({ ...npm, depName })).groupName,
      "AntelopeJS tooling configs",
      depName,
    );
    assert.equal((await rules({ ...npm, depName })).automerge, true, depName);
  }
  const docsAction = {
    repository: "AntelopeJS/interface-core",
    manager: "github-actions",
    depName: "AntelopeJS/tooling-configs",
    currentVersion: "v0.10.6",
    updateType: "minor",
    packageFile: ".github/workflows/deploy.yml",
  };
  assert.deepEqual(await rules(docsAction), {
    enabled: true,
    groupName: "AntelopeJS tooling configs",
    automerge: true,
    minimumReleaseAge: undefined,
  });
});

async function automerges(
  repository: string,
  baseBranch: string,
): Promise<boolean[]> {
  const vue = {
    repository,
    baseBranch,
    manager: "npm",
    depName: "vue",
    currentVersion: "3.4.0",
    packageFile: "package.json",
  };
  return [
    (
      await rules({
        ...testStack,
        repository,
        baseBranch,
        updateType: "patch",
        packageFile: "antelope.config.ts",
      })
    ).automerge,
    (await rules({ ...vue, updateType: "minor" })).automerge,
    (await rules({ ...vue, updateType: "major" })).automerge,
  ];
}

test("a person merges in k8s-gitops-infra, antelope-hardening and antelope-compliance, and in cloud outside develop", async () => {
  for (const repository of [
    "AntelopeJS/k8s-gitops-infra",
    "AntelopeJS/antelope-hardening",
    "AntelopeJS/antelope-compliance",
  ]) {
    for (const baseBranch of ["main", "develop"])
      assert.deepEqual(
        await automerges(repository, baseBranch),
        [false, false, false],
        `${repository} ${baseBranch}`,
      );
  }
  assert.deepEqual(await automerges("AntelopeJS/cloud", "main"), [
    false,
    false,
    false,
  ]);
});

test("in the Altab-S-R-L repositories the AntelopeJS packages merge on green and a person merges every third-party update", async () => {
  for (const baseBranch of ["main", "develop"])
    assert.deepEqual(
      await automerges("Altab-S-R-L/omnitec-dashboard", baseBranch),
      [true, false, false],
      baseBranch,
    );
  const action = {
    repository: "Altab-S-R-L/omnitec-dashboard",
    manager: "github-actions",
    depName: "actions/checkout",
    currentVersion: "v7.0.1",
    updateType: "minor",
    packageFile: ".github/workflows/deploy.yml",
  };
  assert.equal((await rules(action)).automerge, false);
});

test("an AntelopeJS packages update of an Altab-S-R-L repository merges through GitHub's auto-merge and the merge queue, never through Renovate's own check", async () => {
  assert.equal(
    getPlatformPrOptions(await branchOf("Altab-S-R-L/omnitec-dashboard"))
      .usePlatformAutomerge,
    true,
  );
  assert.equal(await renovateMerges("Altab-S-R-L/omnitec-dashboard"), false);
});

test("Renovate proposes no change to a workflow antelopejs-sync writes, whose action pins move in tooling-configs, and still updates a hand-written one", async () => {
  const setupNode = {
    repository: "AntelopeJS/dms-mailing",
    manager: "github-actions",
    depName: "actions/setup-node",
    currentVersion: "v7.1.0",
  };
  for (const packageFile of [
    ".github/workflows/ci.yml",
    ".github/workflows/release.yml",
    ".github/workflows/next-sync.yml",
  ]) {
    for (const updateType of ["minor", "major", "digest", "pinDigest"])
      assert.equal(
        (await rules({ ...setupNode, updateType, packageFile })).enabled,
        false,
        `${packageFile} ${updateType}`,
      );
  }
  assert.equal(
    (
      await rules({
        ...setupNode,
        updateType: "minor",
        packageFile: ".github/workflows/deploy.yml",
      })
    ).enabled,
    true,
  );
  assert.equal(
    (
      await rules({
        ...setupNode,
        repository: "AntelopeJS/.github",
        updateType: "minor",
        packageFile: ".github/workflows/next-sync.yml",
      })
    ).enabled,
    true,
    "the shared next-sync.yml of AntelopeJS/.github",
  );
});

test("cloud's updates into develop merge on green", async () => {
  assert.deepEqual(await automerges("AntelopeJS/cloud", "develop"), [
    true,
    true,
    true,
  ]);
});

/** The GitHub a Renovate run sees: a base branch with or without a merge queue, and a green pull request Renovate's own check may merge or queue. */
const github = {
  mergeQueue: true,
  inQueue: false,
  merge: (): void => undefined,
};
platforms.set("stub", {
  isBranchMergeQueueEnabled: () => Promise.resolve(github.mergeQueue),
  isPrInMergeQueue: () => Promise.resolve(github.inQueue),
  getBranchStatus: () => Promise.resolve("green"),
  mergePr: () => {
    github.merge();
    return Promise.resolve(true);
  },
});
platformScmImpls.set(
  "stub",
  class {
    isBranchModified(): Promise<boolean> {
      return Promise.resolve(false);
    }
  },
);
setPlatformApi("stub");

/** The config of the AntelopeJS packages branch of `repository`, as Renovate's own automerge check reads it. */
async function branchOf(repository: string): Promise<Config> {
  const upgrade = {
    repository,
    baseBranch: "main",
    manager: "npm",
    depName: "@antelopejs/interface-core",
    currentVersion: "1.2.0",
    updateType: "minor",
    packageFile: "package.json",
  };
  const result = await applyPackageRules(
    { ...config, ...upgrade, packageName: upgrade.depName },
    "pre-lookup",
  );
  generateBranchName(result);
  return { ...result, isConflicted: false };
}

/** Whether a Renovate run's own automerge check merges a green pull request of `repository` into a base without a merge queue. */
async function renovateMerges(repository: string): Promise<boolean> {
  let merged = false;
  Object.assign(github, {
    mergeQueue: false,
    inQueue: false,
    merge: () => (merged = true),
  });
  await checkAutoMerge(
    { number: 1, title: "Update AntelopeJS packages" },
    await branchOf(repository),
  );
  return merged;
}

const MINUTE = 60 * 1000;
/** dms#1374's head: Renovate armed GitHub's auto-merge at 23:36:51, and GitHub queued it once its checks were green. */
const ARMED_AT = "2026-11-30T23:36:51Z";
const GREEN_AT = Date.parse("2026-11-30T23:42:19Z");
/** Renovate pushed a new head at 15:59:31. */
const HEAD_END = Date.parse("2026-12-01T15:59:31Z");
/** Each merge group of the head failed its checks five to seven minutes after the queue took it; the replay removes it after five. */
const QUEUE_RUN = 5 * MINUTE;
/** The runs of Renovate that put the head back in the merge queue itself, each after the queue removed it. */
const RENOVATE_RUNS = [
  "2026-11-30T23:53:07Z",
  "2026-12-01T00:07:19Z",
  "2026-12-01T00:21:35Z",
  "2026-12-01T00:32:48Z",
  "2026-12-01T00:45:40Z",
  "2026-12-01T01:05:56Z",
  "2026-12-01T01:14:07Z",
  "2026-12-01T01:21:47Z",
  "2026-12-01T01:28:16Z",
  "2026-12-01T01:37:10Z",
  "2026-12-01T03:33:15Z",
  "2026-12-01T03:54:41Z",
  "2026-12-01T04:32:42Z",
  "2026-12-01T05:08:57Z",
  "2026-12-01T05:37:17Z",
  "2026-12-01T05:48:26Z",
  "2026-12-01T05:57:50Z",
  "2026-12-01T06:12:43Z",
  "2026-12-01T07:14:17Z",
  "2026-12-01T07:30:11Z",
  "2026-12-01T07:39:18Z",
  "2026-12-01T07:46:59Z",
  "2026-12-01T10:01:22Z",
  "2026-12-01T15:53:30Z",
].map(Date.parse);
/** The hourly Renovate sweep at minute 29, from the first hour after the queue took the head. */
const SWEEP_RUNS = Array.from(
  { length: 16 },
  (_, hour) => Date.parse("2026-12-01T00:29:00Z") + hour * 60 * MINUTE,
);

/** A search node of the sweep for the head, as GitHub's GraphQL API answers it. */
function sweepNode(armed: boolean, removals: number[]): Json {
  const last =
    removals.length === 0
      ? { __typename: "AutoMergeEnabledEvent" }
      : {
          __typename: "RemovedFromMergeQueueEvent",
          actor: { login: "github-merge-queue" },
        };
  return {
    number: 1374,
    isDraft: false,
    headRefName: "renovate/antelopejs-packages",
    baseRefName: "main",
    isCrossRepository: false,
    isInMergeQueue: github.inQueue,
    mergeable: "MERGEABLE",
    body: "🚦 **Automerge**: Enabled.",
    autoMergeRequest: armed ? { enabledAt: ARMED_AT } : null,
    repository: {
      nameWithOwner: "AntelopeJS/dms",
      isArchived: false,
      defaultBranchRef: { name: "main" },
      mergeQueue: { id: "MQ_1" },
    },
    commits: {
      nodes: [
        {
          commit: {
            oid: "b".repeat(40),
            committedDate: ARMED_AT,
            author: {
              email: "29139614+renovate[bot]@users.noreply.github.com",
            },
            statusCheckRollup: { state: "SUCCESS" },
          },
        },
      ],
    },
    removals: {
      nodes: removals.slice(-3).map((at) => ({
        createdAt: new Date(at).toISOString(),
        actor: { login: "github-merge-queue" },
      })),
    },
    timelineItems: { nodes: [last] },
  };
}

/**
 * Replays dms#1374's head from 2026-11-30 23:42 to 2026-12-01 15:59: each run of Renovate's own automerge check at the
 * times it queued the head, the sweep each hour, and the merge queue removing the head each time its merge group fails.
 * Returns the times the queue took the head.
 */
async function replayDms1374(): Promise<string[]> {
  const branch = await branchOf("AntelopeJS/dms");
  const queued: number[] = [];
  const removals: number[] = [];
  let armed = true;
  let now = GREEN_AT;
  const enter = (): void => {
    queued.push(now);
    github.inQueue = true;
  };
  const settle = (): void => {
    const leaveAt = (queued.at(-1) ?? 0) + QUEUE_RUN;
    if (!github.inQueue || leaveAt > now) return;
    removals.push(leaveAt);
    github.inQueue = false;
    armed = false;
  };
  Object.assign(github, { mergeQueue: true, inQueue: false, merge: enter });
  enter();
  const runs = [
    ...RENOVATE_RUNS.map((at) => ({ at, sweep: false })),
    ...SWEEP_RUNS.map((at) => ({ at, sweep: true })),
  ].sort((a, b) => a.at - b.at);
  for (const run of runs) {
    now = run.at;
    settle();
    if (!run.sweep)
      await checkAutoMerge(
        { number: 1374, title: "Update AntelopeJS packages" },
        branch,
      );
    const pull = run.sweep ? parsePull(sweepNode(armed, removals)) : null;
    if (pull !== null && moveOf(pull, () => false, now) === "rearm") {
      armed = true;
      enter();
    }
  }
  now = HEAD_END;
  settle();
  return queued.map((at) => new Date(at).toISOString());
}

test("the merge queue takes a head once: the sweep never re-arms a head the queue removed, as replayed on AntelopeJS/dms#1374", async () => {
  assert.equal(
    getPlatformPrOptions(await branchOf("AntelopeJS/dms")).usePlatformAutomerge,
    true,
    "Renovate arms GitHub's auto-merge when it opens a pull request or pushes to it",
  );
  assert.deepEqual(await replayDms1374(), ["2026-11-30T23:42:19.000Z"]);
});

test("Renovate still merges a green update itself in a repository with neither a merge queue nor GitHub's auto-merge, and leaves it to the merge queue in antelopejs-cloud-analyse", async () => {
  assert.equal(await renovateMerges("AntelopeJS/dms-mockup-testing"), true);
  assert.equal(
    await renovateMerges("AntelopeJS/antelopejs-cloud-analyse"),
    false,
  );
});

test("a third-party release waits three days before it can merge on its own, a major included", async () => {
  const vue = {
    repository: "AntelopeJS/dms-media",
    manager: "npm",
    depName: "vue",
    currentVersion: "3.4.0",
    packageFile: "package.json",
  };
  assert.deepEqual(await rules({ ...vue, updateType: "minor" }), {
    enabled: true,
    groupName: "non-major dependencies",
    automerge: true,
    minimumReleaseAge: "3 days",
  });
  assert.equal(
    (await rules({ ...vue, updateType: "major" })).minimumReleaseAge,
    "3 days",
  );
  assert.equal(
    (await rules({ ...vue, updateType: "pin" })).minimumReleaseAge,
    undefined,
  );
  assert.equal(
    (
      await rules({
        ...vue,
        depName: "@antelopejs/interface-dms",
        updateType: "patch",
      })
    ).minimumReleaseAge,
    undefined,
  );
});

test("a digest pin or bump of a GitHub Action merges on its own at once, since a digest has no release date to wait on", async () => {
  const checkout = {
    repository: "AntelopeJS/dms-api",
    manager: "github-actions",
    depName: "actions/checkout",
    currentVersion: "v7.0.1",
    packageFile: ".github/workflows/deploy.yml",
  };
  for (const updateType of ["pinDigest", "digest"]) {
    assert.deepEqual(
      await rules({ ...checkout, updateType }),
      {
        enabled: true,
        groupName: "GitHub Actions",
        automerge: true,
        minimumReleaseAge: undefined,
      },
      updateType,
    );
  }
});

test("template-dms-adonis's synced copy of template-dms-demo gets no update of its own, while its own manifests and other repositories do", async () => {
  const nuxtUi = {
    repository: "AntelopeJS/template-dms-adonis",
    manager: "npm",
    depName: "@nuxt/ui",
    currentVersion: "4.13.0",
    updateType: "patch",
  };
  assert.equal(
    (await rules({ ...nuxtUi, packageFile: "demo/frontend-vue/package.json" }))
      .enabled,
    false,
  );
  assert.equal(
    (
      await rules({
        ...testStack,
        repository: "AntelopeJS/template-dms-adonis",
        updateType: "patch",
        packageFile: "demo/src/test/antelope-modules.ts",
      })
    ).enabled,
    false,
  );
  assert.equal(
    (await rules({ ...nuxtUi, packageFile: "demo/package.json" })).enabled,
    true,
  );
  assert.equal(
    (await rules({ ...nuxtUi, packageFile: "package.json" })).enabled,
    true,
  );
  assert.equal(
    (
      await rules({
        ...nuxtUi,
        repository: "AntelopeJS/template-dms-demo",
        packageFile: "frontend-vue/package.json",
      })
    ).enabled,
    true,
  );
});

test("only the module managers read **/test/**", async () => {
  assert.equal(
    (await rules({ ...testStack, updateType: "patch" })).enabled,
    true,
  );
  assert.equal(
    (
      await rules({
        repository: "AntelopeJS/dms-media",
        manager: "npm",
        depName: "vue",
        currentVersion: "3.4.0",
        updateType: "minor",
        packageFile: "packages/dms-media/src/test/fixture/package.json",
      })
    ).enabled,
    false,
  );
});

test("the custom managers read every shape a project or a test stack pins a module in", () => {
  const managers = preset.customManagers.map((manager) => ({
    files: manager.managerFilePatterns.map(
      (pattern) => new RegExp(pattern.slice(1, -1)),
    ),
    match: new RegExp(manager.matchStrings[0], "g"),
  }));
  const pins = (file: string, text: string): string[] =>
    managers
      .filter(({ files }) => files.some((pattern) => pattern.test(file)))
      .flatMap(({ match }) =>
        Array.from(
          text.matchAll(match),
          (found) => `${found.groups?.depName}@${found.groups?.currentValue}`,
        ),
      );

  assert.deepEqual(
    pins(
      "antelope.config.ts",
      'source: {\n  type: "package",\n  package: "@antelopejs/dms",\n  version: ">=0.21.3 <0.22.0",\n}',
    ),
    ["@antelopejs/dms@>=0.21.3 <0.22.0"],
  );
  assert.deepEqual(
    pins(
      "e2e/playground/antelope.config.ts",
      "package: '@antelopejs/api', version: '^1.7.5'",
    ),
    ["@antelopejs/api@^1.7.5"],
  );
  assert.deepEqual(
    pins(
      "src/test/antelope.test.ts",
      'package: "@antelopejs/api",\n        version: "1.7.3",',
    ),
    ["@antelopejs/api@1.7.3"],
  );
  assert.deepEqual(
    pins(
      "packages/dms-mailing/src/test/antelope-modules.ts",
      'package: "@antelopejs/nodemailer",\n    version: "0.0.12",',
    ),
    ["@antelopejs/nodemailer@0.0.12"],
  );
  assert.deepEqual(
    pins(
      "README.md",
      '    stripe: {\n      source: {\n        type: "package",\n        package: "@antelopejs/stripe",\n        version: "~1.3.0",\n      },',
    ),
    ["@antelopejs/stripe@~1.3.0"],
  );
  assert.deepEqual(
    pins(
      "packages/payment-subscriptions/README.md",
      'package: "@antelopejs/stripe", version: "~1.3.0"',
    ),
    ["@antelopejs/stripe@~1.3.0"],
  );
  assert.deepEqual(
    pins(
      "docs/README.md.bak",
      'package: "@antelopejs/stripe", version: "~1.3.0"',
    ),
    [],
  );
  assert.deepEqual(
    pins(
      "packages/dms-media/src/test/stack-modules.json",
      '{\n  "@antelopejs/mongodb": "1.8.4",\n  "@antelopejs/api": "1.7.5"\n}',
    ),
    ["@antelopejs/mongodb@1.8.4", "@antelopejs/api@1.7.5"],
  );
  const [docsAction, ...others] = pins(
    "scripts/ci-gates/gates.mjs",
    readText(new URL("../ci-gates/gates.mjs", import.meta.url)),
  );
  assert.match(
    docsAction ?? "",
    /^AntelopeJS\/tooling-configs@v\d+\.\d+\.\d+$/,
  );
  assert.deepEqual(others, []);
  assert.deepEqual(pins("package.json", '{ "@antelopejs/api": "1.7.5" }'), []);
  assert.deepEqual(
    pins("src/index.ts", 'package: "@antelopejs/api", version: "1.7.5"'),
    [],
  );
});

test("an image behind the Harbor Docker Hub proxy is looked up on Docker Hub", async () => {
  const image = {
    repository: "AntelopeJS/antelope-web",
    manager: "dockerfile",
    datasource: "docker",
    currentVersion: "24",
    updateType: "minor",
    packageFile: "Dockerfile.cloud",
  };
  assert.equal(
    await lookup({
      ...image,
      depName: "harbor.antelopejs.cloud/dockerhub-proxy/library/node",
    }),
    "library/node",
  );
  assert.equal(
    await lookup({
      ...image,
      depName: "harbor.antelopejs.cloud/dockerhub-proxy/bitnami/redis",
    }),
    "bitnami/redis",
  );
  assert.equal(
    await lookup({
      ...image,
      depName: "harbor.antelopejs.cloud/other/library/node",
    }),
    "harbor.antelopejs.cloud/other/library/node",
  );
  assert.equal(await lookup({ ...image, depName: "node" }), "node");
});
