import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { JsonObject } from "../ci-metrics/json.ts";
import { readText } from "./helpers/read.ts";
import { nonRegistrySpecs, registrySpecs } from "./registry-specs.ts";
import {
  commitFiles,
  git,
  hermeticGit,
  packageDirectory,
  repository,
  runStep,
  text,
} from "./workflows-helpers.ts";

describe("release-npm.yml apply dependency ranges, runtime specs", () => {
  test("Apply dependency ranges refuses every runtime preview or non-registry spec but a workspace: one, and warns on a devDependency preview", () => {
    const pinned = packageDirectory(`release-pinned`, {
      name: "@antelopejs/x",
      dependencies: {
        "@antelopejs/a": "0.5.0-next.12.g3f9a2c1",
        "@antelopejs/b": ">=1.0.0 <1.1.0",
      },
      optionalDependencies: { "@antelopejs/d": "1.0.1-next.3.gabc1234" },
      devDependencies: { "@antelopejs/c": "^2.0.0-beta.1" },
    });
    const refused = runStep(text, "Apply dependency ranges", pinned);
    assert.equal(refused.status, 1);
    assert.equal(
      refused.stderr,
      "A stable release depends only on stable registry version ranges. Give each preview a stable range in dependency-ranges, and replace each other spec:\n" +
        "dependencies @antelopejs/a 0.5.0-next.12.g3f9a2c1\noptionalDependencies @antelopejs/d 1.0.1-next.3.gabc1234\n",
    );
    const unpacked = nonRegistrySpecs.filter(
      (spec) => !spec.startsWith("workspace:"),
    );
    const local = packageDirectory(`release-local`, {
      name: "@antelopejs/x",
      dependencies: {
        ...Object.fromEntries(
          unpacked.map((spec, index) => [`@antelopejs/d${index}`, spec]),
        ),
        "@antelopejs/w": "workspace:^",
      },
      peerDependencies: { "@antelopejs/p": "file:../p" },
      optionalDependencies: { "@antelopejs/o": "link:../o" },
      devDependencies: { "@antelopejs/dev": "file:../dev" },
    });
    const unpublishable = runStep(text, "Apply dependency ranges", local);
    assert.equal(unpublishable.status, 1);
    assert.deepEqual(unpublishable.stderr.trim().split("\n").slice(1), [
      ...unpacked.map(
        (spec, index) => `dependencies @antelopejs/d${index} ${spec}`,
      ),
      "peerDependencies @antelopejs/p file:../p",
      "optionalDependencies @antelopejs/o link:../o",
    ]);
    const ranges = packageDirectory(`release-registry`, {
      name: "@antelopejs/x",
      dependencies: Object.fromEntries(
        registrySpecs
          .filter((spec) => !/\d-/.test(spec))
          .map((spec, index) => [`@antelopejs/r${index}`, spec]),
      ),
    });
    assert.equal(runStep(text, "Apply dependency ranges", ranges).status, 0);
    const dev = packageDirectory(`release-dev`, {
      name: "@antelopejs/x",
      dependencies: { "@antelopejs/b": "~1.8.6" },
      devDependencies: { "@antelopejs/c": "^2.0.0-beta.1" },
    });
    const warned = runStep(text, "Apply dependency ranges", dev);
    assert.deepEqual(
      [warned.status, warned.stdout],
      [
        0,
        "::warning::This run keeps the devDependency preview @antelopejs/c ^2.0.0-beta.1.\n",
      ],
    );
    const clean = packageDirectory(`release-clean`, {
      name: "@antelopejs/x",
      dependencies: { "@antelopejs/b": "~1.8.6" },
    });
    const passed = runStep(text, "Apply dependency ranges", clean);
    assert.deepEqual([passed.status, passed.stdout], [0, ""]);
  });
});

describe("release-npm.yml apply dependency ranges, siblings and remaining previews", () => {
  test("Apply dependency ranges refuses a runtime spec on a released workspace sibling that is not workspace:, but not in a repin", () => {
    const manifest = (name: string, fields: JsonObject = {}) =>
      `${JSON.stringify({ name, version: "0.1.0", ...fields })}\n`;
    const own = {
      dependencies: {
        "@antelopejs/interface-x": ">=0.7.0 <0.8.0",
        "@antelopejs/interface-y": "workspace:^",
        "@antelopejs/fixture": "^1.0.0",
        "@antelopejs/b": "~1.8.6",
      },
      peerDependencies: { "@antelopejs/interface-y": "^0.4.0" },
      optionalDependencies: {
        "@antelopejs/interface-x": "0.7.1-next.1.gabc1234",
      },
      devDependencies: {
        "@antelopejs/interface-y": "^0.4.0",
        "@antelopejs/c": "0.2.0-next.1.gabc1234",
      },
    };
    const { directory } = repository("release-literal-siblings", {
      "package.json": JSON.stringify({ name: "workspace", private: true }),
      "packages/interface-x/package.json": manifest("@antelopejs/interface-x"),
      "packages/interface-x/.release-it.json": "{}\n",
      "packages/interface-y/package.json": manifest("@antelopejs/interface-y"),
      "packages/interface-y/.release-it.json": "{}\n",
      "packages/x/test/fixture/package.json": manifest("@antelopejs/fixture"),
      "packages/x/package.json": manifest("@antelopejs/x", own),
      "packages/x/.release-it.json": "{}\n",
    });
    const x = join(directory, "packages", "x");
    const refused = runStep(text, "Apply dependency ranges", x, {
      ...hermeticGit,
      MODE: "stable",
      DEPENDENCY_RANGES: '{"@antelopejs/interface-x":">=0.7.1 <0.8.0"}',
    });
    assert.deepEqual(
      [refused.status, refused.stderr],
      [
        1,
        "A stable release names each workspace sibling as workspace:^, which pnpm pack turns into the range of the version it releases. Replace each literal range with workspace:^:\n" +
          "dependencies @antelopejs/interface-x >=0.7.0 <0.8.0\npeerDependencies @antelopejs/interface-y ^0.4.0\noptionalDependencies @antelopejs/interface-x 0.7.1-next.1.gabc1234\n",
      ],
    );
    const repinned = runStep(text, "Apply dependency ranges", x, {
      ...hermeticGit,
      MODE: "repin",
      DEPENDENCY_RANGES: '{"@antelopejs/c":">=0.2.0 <0.3.0"}',
    });
    assert.doesNotMatch(repinned.stderr, /workspace sibling/);
    git(directory, "checkout", "--quiet", "--", ".");
    commitFiles(directory, "fix(x): name the siblings as workspace:^", {
      "packages/x/package.json": manifest("@antelopejs/x", {
        ...own,
        dependencies: {
          ...own.dependencies,
          "@antelopejs/interface-x": "workspace:^",
        },
        peerDependencies: { "@antelopejs/interface-y": "workspace:^" },
        optionalDependencies: {},
      }),
    });
    const passed = runStep(text, "Apply dependency ranges", x, {
      ...hermeticGit,
      MODE: "stable",
    });
    assert.deepEqual([passed.status, passed.stderr], [0, ""]);
  });
  test("Apply dependency ranges refuses the release while a runtime preview remains after it rewrote another, and names the remaining one", () => {
    const directory = packageDirectory(`release-remaining`, {
      name: "@antelopejs/x",
      dependencies: {
        "@antelopejs/core": "0.6.0-next.1.gabc1234",
        "@antelopejs/db": "0.5.0-next.2.gabc1234",
      },
    });
    const refused = runStep(text, "Apply dependency ranges", directory, {
      MODE: "stable",
      DEPENDENCY_RANGES: '{"@antelopejs/core":">=0.6.0 <0.7.0"}',
    });
    assert.deepEqual(
      [refused.status, refused.stderr],
      [
        1,
        "A stable release depends only on stable registry version ranges. Give each preview a stable range in dependency-ranges, and replace each other spec:\n" +
          "dependencies @antelopejs/db 0.5.0-next.2.gabc1234\n",
      ],
    );
  });
});

describe("release-npm.yml apply dependency ranges, rewrites", () => {
  test("Apply dependency ranges rewrites only the preview specs of a name and names the commit", () => {
    const directory = packageDirectory(`release-ranges`, {
      name: "@antelopejs/x",
      dependencies: { "@antelopejs/core": "0.6.0-next.1.gabc1234" },
      peerDependencies: { "@antelopejs/core": ">=0.5.1 <0.6.0" },
      devDependencies: {
        "@antelopejs/core": "0.6.0-next.1.gabc1234",
        "@antelopejs/db": "0.5.0-next.2.gabc1234",
      },
    });
    const ranges = JSON.stringify({
      "@antelopejs/core": ">=0.6.0 <0.7.0",
      "@antelopejs/db": ">=0.5.0 <0.6.0",
    });
    const applied = runStep(text, "Apply dependency ranges", directory, {
      DEPENDENCY_RANGES: ranges,
    });
    assert.equal(applied.status, 0, applied.stderr);
    assert.equal(
      applied.outputs,
      "message=fix(deps): depend on the stable @antelopejs/core and @antelopejs/db\n",
    );
    assert.deepEqual(JSON.parse(readText(join(directory, "package.json"))), {
      name: "@antelopejs/x",
      dependencies: { "@antelopejs/core": ">=0.6.0 <0.7.0" },
      peerDependencies: { "@antelopejs/core": ">=0.5.1 <0.6.0" },
      devDependencies: {
        "@antelopejs/core": ">=0.6.0 <0.7.0",
        "@antelopejs/db": ">=0.5.0 <0.6.0",
      },
    });
    assert.equal(
      runStep(text, "Apply dependency ranges", directory, {
        DEPENDENCY_RANGES: "{}",
      }).outputs,
      "",
    );
    const stable = runStep(text, "Apply dependency ranges", directory, {
      DEPENDENCY_RANGES: '{"@antelopejs/core":">=0.7.0 <0.8.0"}',
    });
    assert.equal(stable.status, 1);
    assert.match(stable.stderr, /pins to a preview: @antelopejs\/core$/m);
    const absent = runStep(text, "Apply dependency ranges", directory, {
      DEPENDENCY_RANGES: '{"@antelopejs/nope":"~1.0.0"}',
    });
    assert.equal(absent.status, 1);
    assert.match(absent.stderr, /pins to a preview: @antelopejs\/nope$/m);
    for (const range of [
      "file:../x",
      "github:AntelopeJS/x#next",
      "0.7.0-next.1.gabc1234",
      "latest",
      `${Array.from({ length: 40 }, () => "1").join("      ")}!`,
    ]) {
      const invalid = runStep(text, "Apply dependency ranges", directory, {
        DEPENDENCY_RANGES: JSON.stringify({ "@antelopejs/core": range }),
      });
      assert.deepEqual(
        [invalid.status, invalid.stderr],
        [
          1,
          `dependency-ranges must map each name to a stable version range:\n@antelopejs/core ${range}\n`,
        ],
      );
    }
  });
  test("Apply dependency ranges keeps the indentation and the final newline of each package.json it rewrites, a nested one included", () => {
    const original = {
      name: "@antelopejs/x",
      dependencies: {
        "@antelopejs/core": "0.6.0-next.1.gabc1234",
        "left-pad": "^1.3.0",
      },
    };
    const ranges = JSON.stringify({ "@antelopejs/core": ">=0.6.0 <0.7.0" });
    const stable = {
      name: "@antelopejs/x",
      dependencies: {
        "@antelopejs/core": ">=0.6.0 <0.7.0",
        "left-pad": "^1.3.0",
      },
    };
    for (const [label, indent, end] of [
      ["tab", "\t", "\n"],
      ["4 spaces", "    ", "\n"],
      ["tab without a final newline", "\t", ""],
      ["2 spaces", "  ", "\n"],
    ] as const) {
      const manifest = `${JSON.stringify(original, null, indent)}${end}`;
      const { directory } = repository(
        `release-indent-${label.replaceAll(" ", "-")}`,
        { "package.json": manifest, "frontend-vue/package.json": manifest },
      );
      const applied = runStep(text, "Apply dependency ranges", directory, {
        DEPENDENCY_RANGES: ranges,
      });
      assert.equal(applied.status, 0, applied.stderr);
      for (const file of ["package.json", "frontend-vue/package.json"])
        assert.equal(
          readText(join(directory, file)),
          `${JSON.stringify(stable, null, indent)}${end}`,
          `${label} ${file}`,
        );
    }
  });
});
