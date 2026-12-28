import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  commit,
  fakeSystem,
  git,
  manifest,
  repository,
  short,
  tip,
} from "./fixtures.ts";
import { main } from "./train.ts";
import { entry, plan, source } from "./helpers/plan-sources.ts";
import type { Requirement } from "./floors.ts";
import { computePlan } from "./plan.ts";
import { type PackageSource } from "./plan-types.ts";

const frontend = (engines: string) => ({
  name: "@antelopejs/dms-frontend-vue",
  version: "0.24.1",
  private: true,
  engines: {
    node: ">=24",
    "@antelopejs/dms": "*",
    "@antelopejs/dms-frontend": engines,
  },
});

const subject =
  "fix(deps): require dms-frontend 0.11.11, which builds the bundles one after another (#1271)";

function floorsRepository(name: string, version: string): string {
  return repository(name, (path) => {
    commit(path, "feat: first", {
      "package.json": { name, private: true },
      "packages/dms/package.json": manifest("dms", version),
      "packages/dms/.release-it.json": {},
      "packages/dms/frontend-vue/package.json": frontend(">=0.11.8 <0.12.0"),
    });
    git(path, "tag", `v${version}`);
    commit(path, subject, {
      "packages/dms/frontend-vue/package.json": frontend(">=0.11.11 <0.12.0"),
    });
  });
}

const dms = floorsRepository("dms-floors", "0.24.1");
const stableDms = floorsRepository("dms-floors-stable", "1.24.1");

const raise =
  "raises the engines floor on @antelopejs/dms-frontend in frontend-vue/package.json from 0.11.8 to 0.11.11 (>=0.11.8 <0.12.0 -> >=0.11.11 <0.12.0)";

describe("plan", () => {
  test("releases a 0.x patch that raises the floor a nested package.json declares as a minor, and shows the raise", () => {
    const { system, output, errors } = fakeSystem();
    assert.equal(main(["plan", `${dms}:packages/dms`], system), 0, errors());
    assert.equal(
      output(),
      [
        "Release plan from main, 1 package: 1 to release",
        "",
        `1. @antelopejs/dms 0.24.1 -> 0.25.0 (minor)  AntelopeJS/dms-floors:packages/dms@${short(tip(dms))}`,
        `     ${subject}`,
        `     ${raise}`,
        "",
      ].join("\n"),
    );
  });

  test("refuses a 1.x release that raises the nested floor, and releases it when the plan coordinates it", () => {
    const refused = fakeSystem();
    assert.equal(
      main(["plan", `${stableDms}:packages/dms`], refused.system),
      0,
      refused.errors(),
    );
    assert.equal(
      refused.output(),
      [
        "Release plan from main, 1 package: 1 refused",
        "",
        `1. @antelopejs/dms refused  AntelopeJS/dms-floors-stable:packages/dms@${short(tip(stableDms))}`,
        `     ${raise}, which breaks the dependents that lock @antelopejs/dms-frontend: release those dependents with it and plan with --coordinated @antelopejs/dms`,
        "",
      ].join("\n"),
    );
    const coordinated = fakeSystem();
    assert.equal(
      main(
        [
          "plan",
          "--coordinated",
          "@antelopejs/dms",
          `${stableDms}:packages/dms`,
        ],
        coordinated.system,
      ),
      0,
      coordinated.errors(),
    );
    assert.equal(
      coordinated.output(),
      [
        "Release plan from main, 1 package: 1 to release",
        "",
        `1. @antelopejs/dms 1.24.1 -> 1.25.0 (minor)  AntelopeJS/dms-floors-stable:packages/dms@${short(tip(stableDms))}`,
        `     ${subject}`,
        `     ${raise}`,
        "",
      ].join("\n"),
    );
  });

  test("refuses a 1.x release that raises the peerDependencies floor of its package.json", () => {
    const api = repository("peer-floor", (path) => {
      for (const spec of ["^0.3.0", "^0.3.4"])
        commit(path, `fix: require the core ${spec}`, {
          "package.json": manifest("peer-floor", "1.4.2", {
            peerDependencies: { "@antelopejs/interface-core": spec },
          }),
        });
      git(path, "tag", "v1.4.2", "HEAD^");
    });
    const { system, output, errors } = fakeSystem();
    assert.equal(main(["plan", api], system), 0, errors());
    assert.match(
      output(),
      /^1\. @antelopejs\/peer-floor refused .*\n {5}raises the peerDependencies floor on @antelopejs\/interface-core in package\.json from 0\.3\.0 to 0\.3\.4 /m,
    );
  });

  test("refuses a --coordinated name that names no listed package", () => {
    const { system, errors } = fakeSystem();
    assert.equal(
      main(
        ["plan", "--coordinated", "@antelopejs/nope", `${dms}:packages/dms`],
        system,
      ),
      1,
    );
    assert.equal(
      errors(),
      "--coordinated @antelopejs/nope names no listed package.\n",
    );
  });
});

function peer(spec: string, name = "@antelopejs/interface-core"): Requirement {
  return { file: "package.json", field: "peerDependencies", name, spec };
}

function raising(
  stable: string,
  subject: string,
  before: Requirement[],
  after: Requirement[],
): PackageSource {
  return {
    ...source("api", stable, [subject]),
    requirements: after,
    stableRequirements: before,
  };
}

describe("computePlan floors that rise", () => {
  test("releases a 0.x minor that raises a floor, and shows the raise", () => {
    const api = raising(
      "0.4.2",
      "feat!: drop the v1 routes",
      [peer("^0.3.0")],
      [peer("^0.3.4")],
    );
    const planned = entry(plan([api]).entries, "api");
    assert.equal(planned.status, "release");
    assert.deepEqual(
      planned.status === "release" ? [planned.to, planned.reasons] : [],
      [
        "0.5.0",
        [
          "raises the peerDependencies floor on @antelopejs/interface-core in package.json from 0.3.0 to 0.3.4 (^0.3.0 -> ^0.3.4)",
        ],
      ],
    );
  });

  test("releases a 0.x fix that raises a floor as a minor, and shows the raise", () => {
    const api = raising(
      "0.4.2",
      "fix: read the core",
      [peer("^0.3.0")],
      [peer("^0.3.4")],
    );
    const planned = entry(plan([api]).entries, "api");
    assert.deepEqual(
      planned.status === "release"
        ? [planned.to, planned.level, planned.reasons]
        : [],
      [
        "0.5.0",
        "minor",
        [
          "raises the peerDependencies floor on @antelopejs/interface-core in package.json from 0.3.0 to 0.3.4 (^0.3.0 -> ^0.3.4)",
        ],
      ],
    );
  });

  test("refuses a 1.x release that raises a peerDependencies floor, which only a coordinated release ships", () => {
    const refusal =
      "raises the peerDependencies floor on @antelopejs/interface-core in package.json from 1.2.0 to 1.3.0 (^1.2.0 -> ^1.3.0), which breaks the dependents that lock @antelopejs/interface-core: release those dependents with it and plan with --coordinated @antelopejs/api";
    for (const subject of ["feat!: drop the v1 routes", "fix: read the core"]) {
      const api = raising("1.4.2", subject, [peer("^1.2.0")], [peer("^1.3.0")]);
      assert.deepEqual(
        entry(plan([api]).entries, "api"),
        { status: "refused", source: api, reasons: [refusal] },
        subject,
      );
    }
  });

  test("releases a 1.x fix that raises a floor as a minor when the plan coordinates it", () => {
    const api = raising(
      "1.4.2",
      "fix: read the core",
      [peer("^1.2.0")],
      [peer("^1.3.0")],
    );
    const { entries } = computePlan([api], {
      ref: "main",
      exclude: [],
      coordinated: ["@antelopejs/api"],
      contains: () => true,
    });
    const planned = entry(entries, "api");
    assert.deepEqual(
      planned.status === "release"
        ? [planned.to, planned.level, planned.reasons]
        : [],
      [
        "1.5.0",
        "minor",
        [
          "raises the peerDependencies floor on @antelopejs/interface-core in package.json from 1.2.0 to 1.3.0 (^1.2.0 -> ^1.3.0)",
        ],
      ],
    );
  });

  test("releases a 0.x fix that adds a floor as a minor, and refuses a 1.x one", () => {
    const line =
      "adds a peerDependencies floor on @antelopejs/interface-core in package.json at 0.11.11 (>=0.11.11 <0.12.0)";
    const api = raising(
      "0.4.2",
      "fix: read the core",
      [],
      [peer(">=0.11.11 <0.12.0")],
    );
    const planned = entry(plan([api]).entries, "api");
    assert.deepEqual(
      planned.status === "release" ? [planned.to, planned.reasons] : [],
      ["0.5.0", [line]],
    );
    const stable = raising(
      "1.4.2",
      "fix: read the core",
      [],
      [peer(">=0.11.11 <0.12.0")],
    );
    const refused = entry(plan([stable]).entries, "api");
    assert.deepEqual(refused.status === "refused" ? refused.reasons : [], [
      `${line}, which breaks the dependents that lock @antelopejs/interface-core: release those dependents with it and plan with --coordinated @antelopejs/api`,
    ]);
  });
});

describe("computePlan requirements that admit every version", () => {
  test("adding a * requirement is no floor, so a 1.x fix stays a patch", () => {
    const api = raising("1.4.2", "fix: read the core", [], [peer("*")]);
    const planned = entry(plan([api]).entries, "api");
    assert.deepEqual(
      planned.status === "release" ? [planned.to, planned.reasons] : [],
      ["1.4.3", []],
    );
  });
});

describe("computePlan floors of preview pins", () => {
  const pinned = (stable: string): PackageSource => {
    const pin = "1.3.0-next.2.gabc1234";
    return {
      ...source("api", stable, ["fix: read the core"], {
        peerDependencies: { "@antelopejs/interface-core": pin },
      }),
      requirements: [peer(pin)],
      stableRequirements: [peer("^1.2.0")],
    };
  };
  const core = source("interface-core", "1.2.0", ["feat!: new api"]);
  const line =
    "raises the peerDependencies floor on @antelopejs/interface-core in package.json from 1.2.0 to 1.3.0 (^1.2.0 -> >=1.3.0 <1.4.0)";

  test("a peer preview pin raises the floor to the range its release publishes", () => {
    const minor = entry(plan([core, pinned("0.4.2")]).entries, "api");
    assert.deepEqual(
      minor.status === "release" ? [minor.to, minor.reasons] : [],
      ["0.5.0", [line]],
    );
    const refused = entry(plan([core, pinned("1.4.2")]).entries, "api");
    assert.deepEqual(refused.status === "refused" ? refused.reasons : [], [
      `${line}, which breaks the dependents that lock @antelopejs/interface-core: release those dependents with it and plan with --coordinated @antelopejs/api`,
    ]);
  });
});

describe("computePlan floors that stay or go down", () => {
  test("releases a patch whose floors stay or go down as it would with none", () => {
    const preview = "@antelopejs/interface-next";
    const kept = raising(
      "0.4.2",
      "fix: read the core",
      [peer("^0.3.4"), peer("0.5.0-next.1.gabc1234", preview)],
      [peer(">=0.3.4 <0.4.0"), peer("0.5.0-next.9.gdef5678", preview)],
    );
    const lowered = {
      ...raising(
        "0.4.2",
        "fix: read the core",
        [peer("^0.3.4")],
        [peer("^0.3.0")],
      ),
      manifest: { name: "@antelopejs/lowered", version: "0.4.2" },
    };
    const entries = plan([kept, lowered]).entries;
    assert.deepEqual(
      entries.map((planned) =>
        planned.status === "release"
          ? [planned.to, planned.reasons]
          : planned.status,
      ),
      [
        ["0.4.3", []],
        ["0.4.3", []],
      ],
    );
  });
});
