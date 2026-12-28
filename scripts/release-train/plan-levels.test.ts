import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { commit, fakeSystem, git, repository, short, tip } from "./fixtures.ts";
import type { Requirement } from "./floors.ts";
import { main } from "./train.ts";
import {
  entry,
  interfaceDatabase,
  plan,
  source,
} from "./helpers/plan-sources.ts";
import type { Manifest, PackageSource } from "./plan-types.ts";

function outcome(from: PackageSource): [string, string[]] | string {
  const found = plan([from]).entries[0];
  return found?.status === "release"
    ? [`${found.to} ${found.level}`, found.reasons]
    : (found?.status ?? "no entry");
}

const planned = (...from: Parameters<typeof source>) =>
  outcome(source(...from));

const mongo = (spec: string): Partial<Manifest> => ({
  dependencies: { mongodb: spec },
});

describe("a dependency major, minors and patches", () => {
  test("plans a minor for a feat commit that moves a runtime dependency to a new major, and names it", () => {
    assert.deepEqual(
      planned(
        "mongodb",
        "1.8.15",
        ["feat(deps): update dependency mongodb to v7"],
        mongo("^7.0.0"),
        mongo("^6.10.0"),
      ),
      [
        "1.9.0 minor",
        ["moves dependencies mongodb ^6.10.0 -> ^7.0.0, a new major"],
      ],
    );
  });

  test("plans a minor for a tooling commit alone, and for a move of a peerDependencies or optionalDependencies spec", () => {
    assert.deepEqual(
      planned(
        "mongodb",
        "1.8.15",
        ["chore(deps): update dependency mongodb"],
        mongo("^7.0.0"),
        mongo("^6.10.0"),
      ),
      [
        "1.9.0 minor",
        ["moves dependencies mongodb ^6.10.0 -> ^7.0.0, a new major"],
      ],
    );
    assert.deepEqual(
      planned(
        "peers",
        "1.8.15",
        ["fix: x"],
        { peerDependencies: { vue: ">=4.0.0 <5.0.0" } },
        { peerDependencies: { vue: ">=3.0.0 <4.0.0" } },
      ),
      [
        "1.9.0 minor",
        [
          "moves peerDependencies vue >=3.0.0 <4.0.0 -> >=4.0.0 <5.0.0, a new major",
        ],
      ],
    );
    assert.deepEqual(
      planned(
        "optional",
        "1.8.15",
        ["fix: x"],
        { optionalDependencies: { fsevents: "^3.0.0" } },
        { optionalDependencies: { fsevents: "^2.3.0" } },
      ),
      [
        "1.9.0 minor",
        ["moves optionalDependencies fsevents ^2.3.0 -> ^3.0.0, a new major"],
      ],
    );
  });

  test("plans a minor for a 0.x move that leaves the caret range of the old floor", () => {
    assert.deepEqual(
      planned("tilde", "1.2.3", ["fix: x"], mongo("~0.6.0"), mongo("~0.5.1")),
      [
        "1.3.0 minor",
        ["moves dependencies mongodb ~0.5.1 -> ~0.6.0, a new major"],
      ],
    );
    assert.deepEqual(
      planned("caret", "1.2.3", ["fix: x"], mongo("^0.5.3"), mongo("^0.5.1")),
      ["1.2.4 patch", []],
    );
  });

  test("keeps a patch for a move inside the caret range, and shows it only when no commit asks for a release", () => {
    assert.deepEqual(
      planned(
        "mongodb",
        "1.8.15",
        ["fix: x"],
        mongo("^6.2.0"),
        mongo("^6.1.0"),
      ),
      ["1.8.16 patch", []],
    );
    assert.deepEqual(
      planned(
        "mongodb",
        "1.8.15",
        ["chore(deps): update dependency mongodb"],
        mongo("^6.2.0"),
        mongo("^6.1.0"),
      ),
      ["1.8.16 patch", ["moves dependencies mongodb ^6.1.0 -> ^6.2.0"]],
    );
  });

  test("keeps a patch for a lowered range, an added dependency and a removed dependency", () => {
    assert.deepEqual(
      planned(
        "lowered",
        "1.8.15",
        ["fix: x"],
        mongo("^6.0.0"),
        mongo("^7.0.0"),
      ),
      ["1.8.16 patch", []],
    );
    assert.deepEqual(
      planned("added", "1.8.15", ["fix: x"], mongo("^7.0.0"), {}),
      ["1.8.16 patch", []],
    );
    assert.deepEqual(
      planned("removed", "1.8.15", ["fix: x"], {}, mongo("^7.0.0")),
      ["1.8.16 patch", []],
    );
  });
});

describe("a dependency major, listing and preview pins", () => {
  test("lists the majors before the other changes only when a commit already asks for a release", () => {
    const stable = { dependencies: { mongodb: "^6.10.0", zod: "^3.1.0" } };
    const head = { dependencies: { mongodb: "^7.0.0", zod: "^3.2.0" } };
    assert.deepEqual(planned("both", "1.8.15", ["fix: x"], head, stable), [
      "1.9.0 minor",
      ["moves dependencies mongodb ^6.10.0 -> ^7.0.0, a new major"],
    ]);
    assert.deepEqual(planned("both", "1.8.15", ["chore: x"], head, stable), [
      "1.9.0 minor",
      [
        "moves dependencies mongodb ^6.10.0 -> ^7.0.0, a new major",
        "moves dependencies zod ^3.1.0 -> ^3.2.0",
      ],
    ]);
  });

  test("reads a preview pin as the range the release publishes for it", () => {
    const pin = {
      dependencies: {
        "@antelopejs/interface-database": "0.5.0-next.12.g3f9a2c1",
      },
    };
    const stableMajor = {
      dependencies: { "@antelopejs/interface-database": ">=0.4.0 <0.5.0" },
    };
    const stableSame = {
      dependencies: { "@antelopejs/interface-database": ">=0.5.0 <0.6.0" },
    };
    const dependent = (stable: Partial<Manifest>) =>
      source("mongodb", "1.8.6", ["fix: x"], pin, stable);
    const entries = (stable: Partial<Manifest>) =>
      plan([interfaceDatabase, dependent(stable)]).entries;
    const major = entry(entries(stableMajor), "mongodb");
    assert.deepEqual(
      major.status === "release"
        ? [major.to, major.level, major.reasons, major.ranges]
        : [],
      [
        "1.9.0",
        "minor",
        [
          "moves dependencies @antelopejs/interface-database >=0.4.0 <0.5.0 -> >=0.5.0 <0.6.0, a new major",
        ],
        { "@antelopejs/interface-database": ">=0.5.0 <0.6.0" },
      ],
    );
    const same = entry(entries(stableSame), "mongodb");
    assert.deepEqual(
      same.status === "release" ? [same.to, same.level, same.reasons] : [],
      ["1.8.7", "patch", []],
    );
  });
});

describe("a raised engines.node floor", () => {
  const node = (spec: string): Partial<Manifest> => ({
    engines: { node: spec },
  });

  test("plans a minor for a fix commit that raises it, and names the raise", () => {
    assert.deepEqual(
      planned("node", "1.8.15", ["fix: x"], node(">=20"), node(">=18")),
      [
        "1.9.0 minor",
        [
          "raises the engines floor on node from 18.0.0 to 20.0.0 (>=18 -> >=20)",
        ],
      ],
    );
    assert.deepEqual(
      planned("node", "1.8.15", ["chore: x"], node(">=20"), node(">=18")),
      [
        "1.9.0 minor",
        [
          "raises the engines floor on node from 18.0.0 to 20.0.0 (>=18 -> >=20)",
        ],
      ],
    );
  });

  test("plans a minor for a floor added where the stable release had none", () => {
    const added = [
      "1.9.0 minor",
      ["adds an engines floor on node at 20.0.0 (>=20)"],
    ];
    assert.deepEqual(
      planned("node", "1.8.15", ["fix: x"], node(">=20"), {}),
      added,
    );
    assert.deepEqual(
      planned("node", "1.8.15", ["fix: x"], node(">=20"), { engines: {} }),
      added,
    );
  });

  test("keeps a patch when the floor stays, goes down, has no spec or cannot be read, and for a first release", () => {
    assert.deepEqual(
      planned("node", "1.8.15", ["fix: x"], node(">=20"), node(">=20")),
      ["1.8.16 patch", []],
    );
    assert.deepEqual(
      planned("node", "1.8.15", ["fix: x"], node(">=18"), node(">=20")),
      ["1.8.16 patch", []],
    );
    assert.deepEqual(planned("node", "1.8.15", ["fix: x"], {}, node(">=20")), [
      "1.8.16 patch",
      [],
    ]);
    assert.deepEqual(
      planned("node", "1.8.15", ["fix: x"], node("latest"), node(">=18")),
      ["1.8.16 patch", []],
    );
    assert.deepEqual(
      planned("node", "1.8.15", ["fix: x"], node(">=20"), node("latest")),
      ["1.8.16 patch", []],
    );
    assert.deepEqual(planned("first", null, ["feat: x"], node(">=20")), [
      "0.1.0 patch",
      [],
    ]);
  });

  test("lists the dependency majors before the node raise, and the node raise before the floors", () => {
    const core = (spec: string): Requirement => ({
      file: "package.json",
      field: "peerDependencies",
      name: "@antelopejs/interface-core",
      spec,
    });
    assert.deepEqual(
      outcome({
        ...source(
          "all",
          "0.8.15",
          ["fix: x"],
          { ...mongo("^7.0.0"), ...node(">=20") },
          { ...mongo("^6.10.0"), ...node(">=18") },
        ),
        requirements: [core("^0.3.4")],
        stableRequirements: [core("^0.3.0")],
      }),
      [
        "0.9.0 minor",
        [
          "moves dependencies mongodb ^6.10.0 -> ^7.0.0, a new major",
          "raises the engines floor on node from 18.0.0 to 20.0.0 (>=18 -> >=20)",
          "raises the peerDependencies floor on @antelopejs/interface-core in package.json from 0.3.0 to 0.3.4 (^0.3.0 -> ^0.3.4)",
        ],
      ],
    );
  });
});

const pinned = {
  name: "@antelopejs/mongodb",
  version: "1.8.15",
  engines: { node: ">=18" },
  dependencies: { mongodb: "^6.10.0" },
};

const levels = repository("levels", (path) => {
  commit(path, "feat: first", { "package.json": pinned });
  git(path, "tag", "v1.8.15");
  commit(path, "feat(deps): update dependency mongodb to v7 (#12)", {
    "package.json": {
      ...pinned,
      engines: { node: ">=20" },
      dependencies: { mongodb: "^7.0.0" },
    },
  });
});

const oddEngines = repository("oddEngines", (path) => {
  commit(path, "feat: first", {
    "package.json": { ...pinned, name: "@antelopejs/oddEngines" },
  });
  git(path, "tag", "v1.8.15");
  commit(path, "fix: read the engines of a list", {
    "package.json": {
      ...pinned,
      name: "@antelopejs/oddEngines",
      engines: ["node>=20"],
    },
  });
});

describe("plan", () => {
  test("plans a minor for a feat commit that moves a dependency to a new major and raises the node floor, and shows why", () => {
    const { system, output, errors } = fakeSystem();
    assert.equal(main(["plan", levels], system), 0, errors());
    assert.equal(
      output(),
      [
        "Release plan from main, 1 package: 1 to release",
        "",
        `1. @antelopejs/mongodb 1.8.15 -> 1.9.0 (minor)  AntelopeJS/levels@${short(tip(levels))}`,
        "     feat(deps): update dependency mongodb to v7 (#12)",
        "     moves dependencies mongodb ^6.10.0 -> ^7.0.0, a new major",
        "     raises the engines floor on node from 18.0.0 to 20.0.0 (>=18 -> >=20)",
        "",
      ].join("\n"),
    );
  });

  test("ignores an engines field that is not an object with a node string", () => {
    const { system, output, errors } = fakeSystem();
    assert.equal(main(["plan", oddEngines], system), 0, errors());
    assert.equal(
      output(),
      [
        "Release plan from main, 1 package: 1 to release",
        "",
        `1. @antelopejs/oddEngines 1.8.15 -> 1.8.16 (patch)  AntelopeJS/oddEngines@${short(tip(oddEngines))}`,
        "     fix: read the engines of a list",
        "",
      ].join("\n"),
    );
  });
});
