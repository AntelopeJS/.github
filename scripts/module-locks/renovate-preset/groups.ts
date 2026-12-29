import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applied,
  branch,
  generateBranchName,
  getRangeStrategy,
  rules,
  testStack,
} from "../helpers/renovate-engine.ts";

test("a minor bump of a test stack module merges through the queue in one AntelopeJS packages pull request", async () => {
  assert.deepEqual(await rules({ ...testStack, updateType: "minor" }), {
    enabled: true,
    groupName: "AntelopeJS packages",
    automerge: true,
    minimumReleaseAge: undefined,
  });
});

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
  for (const upgrade of [
    {
      repository: "AntelopeJS/tooling-configs",
      manager: "npm",
      depName: "oxfmt",
      currentVersion: "0.80.0",
      updateType: "minor",
      packageFile: "package.json",
    },
    {
      repository: "AntelopeJS/tooling-configs",
      manager: "npm",
      depName: "oxlint",
      currentVersion: "1.96.0",
      updateType: "minor",
      packageFile: "package.json",
    },
    {
      repository: "AntelopeJS/tooling-configs",
      manager: "npm",
      depName: "@oxlint/plugins",
      currentVersion: "1.0.0",
      updateType: "major",
      packageFile: "package.json",
    },
    {
      repository: "AntelopeJS/.github",
      manager: "custom.regex",
      depName: "AntelopeJS/tooling-configs",
      currentVersion: "v0.13.0",
      updateType: "minor",
      packageFile: "scripts/ci-gates/gates.mjs",
    },
  ]) {
    const res = await applied(upgrade);
    assert.equal(res.groupName, "AntelopeJS packages", upgrade.depName);
    assert.equal(res.separateMajorMinor, false, upgrade.depName);
    assert.deepEqual(res.schedule, ["* 0-3 * * *"], upgrade.depName);
  }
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
    const result = await applied(upgrade);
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
