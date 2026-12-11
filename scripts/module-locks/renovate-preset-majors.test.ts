import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyPackageRules,
  branch,
  config,
  rules,
  testStack,
} from "./helpers/renovate-engine.ts";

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

test("oxfmt and oxlint get no pull request of their own in a consumer, and tooling-configs keeps receiving them", async () => {
  for (const depName of ["oxfmt", "oxlint"])
    for (const [repository, enabled] of [
      ["AntelopeJS/interface-core", false],
      ["AntelopeJS/tooling-configs", true],
    ] as const)
      assert.equal(
        (
          await rules({
            manager: "npm",
            currentVersion: "1.0.0",
            updateType: "minor",
            packageFile: "package.json",
            repository,
            depName,
          })
        ).enabled,
        enabled,
        `${repository} ${depName}`,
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
