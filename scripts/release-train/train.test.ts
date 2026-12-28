import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  commit,
  commits,
  dmsDatabase,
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

describe("plan excluded packages", () => {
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
