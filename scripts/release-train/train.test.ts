import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  commit,
  commits,
  dispatches,
  dms,
  dmsDatabase,
  expectedPlan,
  fakeSystem,
  git,
  interfaceDatabase,
  manifest,
  mongodb,
  repository,
  short,
  tip,
} from "./fixtures.ts";
import { main } from "./train.ts";

describe("plan checkouts", () => {
  test("reads each checkout at its default branch and prints the plan", () => {
    const { system, calls, output } = fakeSystem();
    const status = main(
      [
        "plan",
        dmsDatabase,
        mongodb,
        interfaceDatabase,
        `${dms}:packages/automation`,
      ],
      system,
    );
    assert.equal(status, 0);
    assert.equal(output(), expectedPlan());
    assert.deepEqual(dispatches(calls), []);
  });

  test("plans each main since its last stable tag, the dependency first, and moves a pin of a preview built on the dependency's main to its stable range", () => {
    const ids = { preview: "", count: "" };
    const dependency = repository("trunk-interface", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("trunk-interface", "0.4.1"),
      });
      commit(path, "fix(query): trim the rows", {
        "src/rows.ts": "export {};\n",
      });
      commit(path, "chore(release): v0.4.2", {
        "package.json": manifest("trunk-interface", "0.4.2"),
      });
      git(path, "tag", "v0.4.2");
      ids.preview = commit(path, "fix(query): close the cursor (#21)", {
        "src/cursor.ts": "export {};\n",
      });
      ids.count = git(path, "rev-list", "--count", ids.preview);
      commit(path, "ci: cache the store (#22)", { "ci.txt": "x\n" });
    });
    const pin = `0.4.3-next.${ids.count}.g${short(ids.preview)}`;
    const dependent = repository("trunk-dependent", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("trunk-dependent", "1.2.0", {
          dependencies: { "@antelopejs/trunk-interface": ">=0.4.2 <0.5.0" },
        }),
      });
      git(path, "tag", "v1.2.0");
      commit(path, "fix(api): read with the cursor (#8)", {
        "package.json": manifest("trunk-dependent", "1.2.0", {
          dependencies: { "@antelopejs/trunk-interface": pin },
        }),
      });
    });
    const { system, output, errors } = fakeSystem();
    assert.equal(main(["plan", dependent, dependency], system), 0, errors());
    assert.equal(
      output(),
      [
        "Release plan from main, 2 packages: 2 to release",
        "",
        `1. @antelopejs/trunk-interface 0.4.2 -> 0.4.3 (patch)  AntelopeJS/trunk-interface@${short(tip(dependency))}`,
        "     fix(query): close the cursor (#21)",
        `2. @antelopejs/trunk-dependent 1.2.0 -> 1.2.1 (patch)  AntelopeJS/trunk-dependent@${short(tip(dependent))}`,
        "     fix(api): read with the cursor (#8)",
        `     @antelopejs/trunk-interface ${pin} -> >=0.4.3 <0.5.0`,
        "",
      ].join("\n"),
    );
  });

  for (const [label, file] of [
    ["config", "playground/antelope.config.ts"],
    ["test", "antelope.test.ts"],
  ])
    test(`moves a preview that only ${file} pins to its stable range`, () => {
      const ids = { preview: "", count: "" };
      const module = repository(`${label}-module`, (path) => {
        commit(path, "feat: first", {
          "package.json": manifest(`${label}-module`, "1.8.15"),
        });
        git(path, "tag", "v1.8.15");
        ids.preview = commit(path, "fix(feed): close the change feed (#30)", {
          "src/feed.ts": "export {};\n",
        });
        ids.count = git(path, "rev-list", "--count", ids.preview);
      });
      const pin = `1.8.16-next.${ids.count}.g${short(ids.preview)}`;
      const config = (version: string) =>
        `export default {\n  modules: {\n    module: {\n      source: {\n        type: "package",\n        package: "@antelopejs/${label}-module",\n        version: "${version}",\n      },\n    },\n  },\n};\n`;
      const playground = repository(`${label}-playground`, (path) => {
        commit(path, "feat: first", {
          "package.json": manifest(`${label}-playground`, "0.26.0"),
          [file]: config("~1.8.15"),
        });
        git(path, "tag", "v0.26.0");
        commit(path, "chore(playground): load the module preview", {
          [file]: config(pin),
        });
      });
      const { system, output, errors } = fakeSystem();
      assert.equal(main(["plan", playground, module], system), 0, errors());
      assert.equal(
        output(),
        [
          "Release plan from main, 2 packages: 1 to release, 1 to repin",
          "",
          `1. @antelopejs/${label}-module 1.8.15 -> 1.8.16 (patch)  AntelopeJS/${label}-module@${short(tip(module))}`,
          "     fix(feed): close the change feed (#30)",
          `2. @antelopejs/${label}-playground repins previews, publishes nothing  AntelopeJS/${label}-playground@${short(tip(playground))}`,
          `     @antelopejs/${label}-module ${pin} -> >=1.8.16 <1.9.0 in ${file}`,
          "",
        ].join("\n"),
      );
    });
});

describe("plan tooling-only cycles and excluded packages", () => {
  test("a tooling-only cycle plans a patch only when it changes a runtime dependency of the published package.json", () => {
    const tooling = (name: string, dependencies: Record<string, string>) =>
      repository(name, (path) => {
        commit(path, "feat: first", {
          "package.json": manifest(name, "0.4.2", {
            dependencies: { mongodb: "^6.21.0" },
            devDependencies: { "@antelopejs/tooling-configs": "^0.7.0" },
          }),
        });
        git(path, "tag", "v0.4.2");
        commit(path, "build: move to @antelopejs/tooling-configs 0.8", {
          "package.json": manifest(name, "0.4.2", {
            dependencies,
            devDependencies: { "@antelopejs/tooling-configs": "^0.8.0" },
          }),
        });
      });
    const kept = tooling("tooling-kept", { mongodb: "^6.21.0" });
    const moved = tooling("tooling-moved", { mongodb: "^6.22.0" });
    const { system, output } = fakeSystem();
    assert.equal(main(["plan", kept, moved], system), 0);
    assert.equal(
      output(),
      [
        "Release plan from main, 1 package: 1 to release",
        "",
        `1. @antelopejs/tooling-moved 0.4.2 -> 0.4.3 (patch)  AntelopeJS/tooling-moved@${short(tip(moved))}`,
        "     moves dependencies mongodb ^6.21.0 -> ^6.22.0",
        "Unchanged: @antelopejs/tooling-kept, only build commits since 0.4.2",
        "",
      ].join("\n"),
    );
  });
  test("an excluded package refuses the packages that pin its preview at runtime", () => {
    const { system, output } = fakeSystem();
    const status = main(
      [
        "plan",
        "--exclude",
        "@antelopejs/interface-database",
        interfaceDatabase,
        mongodb,
        dmsDatabase,
      ],
      system,
    );
    assert.equal(status, 0);
    assert.equal(
      output(),
      [
        "Release plan from main, 1 package: 1 refused",
        "",
        `1. @antelopejs/mongodb refused  AntelopeJS/mongodb@${short(tip(mongodb))}`,
        `     depends on preview @antelopejs/interface-database@0.4.3-next.12.g${short(commits.cursor)}, which is not in this release`,
        "Unchanged: @antelopejs/dms-database, only chore commits since 0.5.3",
        "Not now: @antelopejs/interface-database",
        "",
      ].join("\n"),
    );
  });
});
