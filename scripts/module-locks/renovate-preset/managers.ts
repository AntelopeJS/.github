import assert from "node:assert/strict";
import { test } from "node:test";
import { readText } from "../../release-train/helpers/read.ts";
import {
  lookup,
  preset,
  rules,
  testStack,
} from "../helpers/renovate-engine.ts";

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

test("a digest pin of a GitHub Action merges on its own at once, while a person merges a digest bump, in a pull request apart from the other action updates", async () => {
  const checkout = {
    repository: "AntelopeJS/dms-api",
    manager: "github-actions",
    depName: "actions/checkout",
    currentVersion: "v7.0.1",
    packageFile: ".github/workflows/deploy.yml",
  };
  const pinned = {
    enabled: true,
    groupName: "GitHub Actions",
    automerge: true,
    minimumReleaseAge: undefined,
  };
  const read = {
    ...pinned,
    groupName: "GitHub Actions digests",
    automerge: false,
  };
  assert.deepEqual(
    await rules({ ...checkout, updateType: "pinDigest" }),
    pinned,
  );
  assert.deepEqual(await rules({ ...checkout, updateType: "digest" }), read);
  assert.deepEqual(
    await rules({
      ...checkout,
      repository: "AntelopeJS/cloud",
      baseBranch: "develop",
      updateType: "digest",
    }),
    read,
    "cloud's develop, whose updates merge on green",
  );
  assert.equal(
    (
      await rules({
        ...checkout,
        depName: "AntelopeJS/tooling-configs",
        updateType: "digest",
      })
    ).automerge,
    true,
    "an action of AntelopeJS",
  );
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
  for (const path of [
    "**/node_modules/**",
    "**/__tests__/**",
    "**/tests/**",
    "workflow-templates/**",
  ])
    assert.ok(preset.ignorePaths.includes(path), path);
  assert.equal(preset.ignorePaths.includes("**/test/**"), false);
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
      "src/test/harness.ts",
      'package: "@antelopejs/dms",\n        version: "0.30.0",',
    ),
    ["@antelopejs/dms@0.30.0"],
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
  const [docsAction, skillsCli, ...others] = pins(
    "scripts/ci-gates/gates.mjs",
    readText(new URL("../../ci-gates/gates.mjs", import.meta.url)),
  );
  assert.match(
    docsAction ?? "",
    /^AntelopeJS\/tooling-configs@v\d+\.\d+\.\d+$/,
  );
  assert.match(
    skillsCli ?? "",
    /^AntelopeJS\/agent-skills@agent-skills-v\d+\.\d+\.\d+$/,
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
