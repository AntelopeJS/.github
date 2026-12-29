import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type PackageSource } from "./plan-types.ts";
import {
  entry,
  names,
  plan,
  source,
  workspaceOf,
} from "./helpers/plan-sources.ts";

const inRepo = workspaceOf("dms-saas");

describe("computePlan workspace specs", () => {
  test("refuses a runtime dependency that does not resolve from the registry, and lets a devDependency one through", () => {
    const local = source(
      "mongodb",
      "1.8.6",
      ["fix(database): use the local interface"],
      {
        dependencies: {
          "@antelopejs/interface-database": "file:../interface-database",
        },
        peerDependencies: { "@antelopejs/core": "catalog:" },
        optionalDependencies: { "@antelopejs/x": "github:AntelopeJS/x#next" },
        devDependencies: {
          "@antelopejs/tooling-configs": "link:../tooling-configs",
        },
      },
    );
    assert.deepEqual(entry(plan([local]).entries, "mongodb"), {
      status: "refused",
      source: local,
      reasons: [
        "depends on @antelopejs/interface-database@file:../interface-database, which is not a registry version range",
        "depends on @antelopejs/core@catalog:, which is not a registry version range",
        "depends on @antelopejs/x@github:AntelopeJS/x#next, which is not a registry version range",
      ],
    });
  });

  test("lists a package after the workspace siblings it depends on, with the range pnpm packs each spec to", () => {
    const sibling = inRepo("interface-dms-saas", "0.10.0", [
      "feat!: rename the plans",
    ]);
    const quiet = inRepo("interface-dms-core", "0.3.1", []);
    const saas = inRepo("dms-saas", "0.12.1", ["fix: x"], {
      dependencies: {
        "@antelopejs/interface-dms-saas": "workspace:^",
        "@antelopejs/interface-dms-core": "workspace:~",
      },
      peerDependencies: { "@antelopejs/interface-dms-saas": "workspace:*" },
    });
    const { entries } = plan([saas, sibling, quiet]);
    assert.deepEqual(names(entries), [
      "interface-dms-saas",
      "interface-dms-core",
      "dms-saas",
    ]);
    assert.deepEqual(entry(entries, "dms-saas"), {
      status: "release",
      source: saas,
      from: "0.12.1",
      to: "0.12.2",
      level: "patch",
      reasons: [],
      ranges: {},
      kept: [],
      siblings: [
        {
          name: "@antelopejs/interface-dms-saas",
          spec: "workspace:^",
          range: "^0.11.0",
        },
        {
          name: "@antelopejs/interface-dms-core",
          spec: "workspace:~",
          range: "~0.3.1",
        },
        {
          name: "@antelopejs/interface-dms-saas",
          spec: "workspace:*",
          range: "0.11.0",
        },
      ],
    });
  });
});
const dependent = (
  dependencies: Record<string, string>,
  packed = "0.10.0",
) => ({
  ...inRepo("dms-saas", "0.12.1", ["build: move to 0.8"], {
    dependencies,
    peerDependencies: dependencies,
  }),
  stableSiblings: { "@antelopejs/interface-dms-saas": packed },
});

describe("computePlan tooling cycles", () => {
  test("a tooling-only cycle plans a patch when a sibling's release moves the range a workspace spec packs to out of the published one", () => {
    const minor = inRepo("interface-dms-saas", "0.10.0", [
      "feat!: rename the plans",
    ]);
    const patch = inRepo("interface-dms-saas", "0.10.0", ["fix: x"]);
    const quiet = inRepo("interface-dms-saas", "0.10.0", [
      "build: move to 0.8",
    ]);
    const reasons = (
      sibling: PackageSource,
      spec: string,
    ): string[] | string => {
      const found = entry(
        plan([
          dependent(
            { "@antelopejs/interface-dms-saas": spec },
            sibling.stable ?? "",
          ),
          sibling,
        ]).entries,
        "dms-saas",
      );
      return found.status === "release" ? found.reasons : found.status;
    };
    assert.deepEqual(reasons(minor, "workspace:^"), [
      "moves dependencies @antelopejs/interface-dms-saas ^0.10.0 -> ^0.11.0",
      "moves peerDependencies @antelopejs/interface-dms-saas ^0.10.0 -> ^0.11.0",
    ]);
    assert.deepEqual(reasons(minor, "workspace:~"), [
      "moves dependencies @antelopejs/interface-dms-saas ~0.10.0 -> ~0.11.0",
      "moves peerDependencies @antelopejs/interface-dms-saas ~0.10.0 -> ~0.11.0",
    ]);
    assert.deepEqual(reasons(patch, "workspace:*"), [
      "moves dependencies @antelopejs/interface-dms-saas 0.10.0 -> 0.10.1",
      "moves peerDependencies @antelopejs/interface-dms-saas 0.10.0 -> 0.10.1",
    ]);
    assert.equal(reasons(patch, "workspace:^"), "unchanged");
    assert.equal(reasons(patch, "workspace:~"), "unchanged");
    assert.equal(reasons(quiet, "workspace:*"), "unchanged");
    assert.equal(
      reasons(
        inRepo("interface-dms-saas", "1.2.0", ["feat!: rename the plans"]),
        "workspace:^",
      ),
      "unchanged",
    );
    const changed = (
      stableDependencies: Record<string, string>,
    ): string[] | string => {
      const moved = {
        ...inRepo(
          "dms-saas",
          "0.12.1",
          ["build: move to 0.8"],
          { dependencies: { "@antelopejs/interface-dms-saas": "workspace:^" } },
          { dependencies: stableDependencies },
        ),
        stableSiblings: { "@antelopejs/interface-dms-saas": "0.10.0" },
      };
      const found = entry(plan([moved, minor]).entries, "dms-saas");
      return found.status === "release" ? found.reasons : found.status;
    };
    assert.deepEqual(changed({}), [
      "adds dependencies @antelopejs/interface-dms-saas@workspace:^",
    ]);
    assert.deepEqual(
      changed({ "@antelopejs/interface-dms-saas": "workspace:~" }),
      [
        "moves dependencies @antelopejs/interface-dms-saas workspace:~ -> workspace:^",
      ],
    );
    const inherited = {
      ...inRepo("prototype", "0.10.0", ["feat!: x"]),
      manifest: { name: "constructor", version: "0.10.0" },
    };
    const named = {
      ...inRepo("named", "0.12.1", ["build: x"], {
        dependencies: { constructor: "workspace:^" },
      }),
      stableSiblings: {},
    };
    const unread = plan([named, inherited]).entries.find(
      (candidate) => candidate.source === named,
    );
    assert.equal(unread?.status, "unchanged");
  });
});
