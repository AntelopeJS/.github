import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderPlan } from "./plan-render.ts";
import { nonRegistrySpecs, registrySpecs } from "./registry-specs.ts";
import { isRegistrySpec } from "./version.ts";
import {
  at,
  commit,
  interfaceDatabase,
  mongodb,
  plan,
  source,
} from "./helpers/plan-sources.ts";

describe("isRegistrySpec", () => {
  test("accepts a semver range or an npm alias to one, and nothing that resolves outside the registry", () => {
    for (const spec of registrySpecs)
      assert.equal(isRegistrySpec(spec), true, spec);
    for (const spec of nonRegistrySpecs)
      assert.equal(isRegistrySpec(spec), false, spec);
  });

  test(
    "refuses a long run of comparators and spaces in linear time",
    { timeout: 2000 },
    () => {
      assert.equal(
        isRegistrySpec(
          `${Array.from({ length: 40 }, () => "1").join("      ")}!`,
        ),
        false,
      );
    },
  );
});

describe("renderPlan", () => {
  test("lists each release and refusal in order, then the unchanged and the left out", () => {
    const dms = source("dms-database", "0.5.3", ["fix: x"], {
      dependencies: { "@antelopejs/x": "0.2.0-next.3.gabc1234" },
    });
    const nested = {
      ...source("dms-automation", "0.11.1", ["perf: faster"]),
      slug: "AntelopeJS/dms",
      directory: "packages/automation",
    };
    const text = renderPlan(
      plan(
        [
          interfaceDatabase,
          {
            ...mongodb,
            notes: [
              commit("fix(database): close the change feed"),
              commit("chore: tidy"),
            ],
          },
          dms,
          nested,
          source("foo", "1.0.0", ["test: x"]),
          source("bar", "1.0.0", ["fix: y"]),
        ],
        ["@antelopejs/bar"],
      ),
    );
    assert.equal(
      text,
      [
        "Release plan from main, 4 packages: 3 to release, 1 refused",
        "",
        `1. @antelopejs/interface-database 0.4.2 -> 0.5.0 (minor)  AntelopeJS/interface-database@${at("interface-database")}`,
        "     feat(query)!: drop the legacy cursor",
        `2. @antelopejs/mongodb 1.8.6 -> 1.8.7 (patch)  AntelopeJS/mongodb@${at("mongodb")}`,
        "     fix(database): close the change feed",
        "     @antelopejs/interface-database 0.5.0-next.12.g3f9a2c1 -> >=0.5.0 <0.6.0",
        `3. @antelopejs/dms-database refused  AntelopeJS/dms-database@${at("dms-database")}`,
        "     depends on preview @antelopejs/x@0.2.0-next.3.gabc1234, which this train does not list",
        `4. @antelopejs/dms-automation 0.11.1 -> 0.11.2 (patch)  AntelopeJS/dms:packages/automation@${at("dms-automation")}`,
        "     perf: faster",
        "Unchanged: @antelopejs/foo, only test commits since 1.0.0",
        "Not now: @antelopejs/bar",
        "",
      ].join("\n"),
    );
  });

  test("says so when nothing is to release", () => {
    assert.equal(
      renderPlan(plan([source("foo", "1.0.0", [])])),
      "Release plan from main, nothing to release\n\nUnchanged: @antelopejs/foo\n",
    );
  });

  test("shows a control or text-direction character of a commit subject instead of sending it to the terminal", () => {
    const text = renderPlan(
      plan([
        source("foo", "1.0.0", [
          "fix: tidy\u001b[1A\u001b[2Krefused \u009b2J\u202eok",
        ]),
      ]),
    );
    assert.match(
      text,
      /^ {5}fix: tidy\\u\{1b\}\[1A\\u\{1b\}\[2Krefused \\u\{9b\}2J\\u\{202e\}ok$/m,
    );
  });
});
