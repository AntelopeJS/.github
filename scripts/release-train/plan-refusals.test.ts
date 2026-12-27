import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderPlan } from "./plan-render.ts";
import { type Manifest } from "./plan-types.ts";
import {
  at,
  dmsDatabase,
  entry,
  interfaceDatabase,
  mongodb,
  names,
  plan,
  source,
} from "./helpers/plan-sources.ts";

describe("computePlan workspace refusals", () => {
  test("refuses a workspace spec on a sibling the plan cannot pack to a version npm holds", () => {
    const inRepo = (
      name: string,
      stable: string | null,
      subjects: string[],
      fields: Partial<Manifest> = {},
    ) => ({
      ...source(name, stable, subjects, fields),
      slug: "AntelopeJS/dms-saas",
      directory: `packages/${name}`,
    });
    const unreleased = inRepo("fresh", null, []);
    const excluded = inRepo("left", "0.2.0", ["fix: y"]);
    const refused = inRepo("broken", "0.1.0", ["fix: z"], {
      dependencies: { "@antelopejs/a": "file:../a" },
    });
    const bumped = inRepo("bumped", "0.4.0", [], { version: "0.5.0" });
    const elsewhere = source("other", "1.0.0", []);
    const saas = inRepo("dms-saas", "0.12.1", ["fix: x"], {
      dependencies: {
        "@antelopejs/fresh": "workspace:^",
        "@antelopejs/left": "workspace:^",
        "@antelopejs/broken": "workspace:^",
        "@antelopejs/bumped": "workspace:^",
        "@antelopejs/other": "workspace:^",
        "@antelopejs/unlisted": "workspace:^",
        "@antelopejs/path": "workspace:../path",
        "@antelopejs/alias": "workspace:@antelopejs/other@*",
        "@antelopejs/range": "workspace:^0.10.0",
      },
    });
    const { entries } = plan(
      [saas, unreleased, excluded, refused, bumped, elsewhere],
      ["@antelopejs/left"],
    );
    assert.deepEqual(entry(entries, "dms-saas"), {
      status: "refused",
      source: saas,
      reasons: [
        "depends on @antelopejs/fresh@workspace:^, which has no stable release",
        "depends on @antelopejs/broken@workspace:^, which is refused",
        "depends on @antelopejs/bumped@workspace:^, whose package.json holds 0.5.0, not its stable 0.4.0",
        "depends on @antelopejs/other@workspace:^, which this train lists from AntelopeJS/other",
        "depends on @antelopejs/unlisted@workspace:^, which this train does not list",
        "depends on @antelopejs/path@workspace:../path, which is not workspace:*, workspace:^ or workspace:~",
        "depends on @antelopejs/alias@workspace:@antelopejs/other@*, which is not workspace:*, workspace:^ or workspace:~",
        "depends on @antelopejs/range@workspace:^0.10.0, which is not workspace:*, workspace:^ or workspace:~",
      ],
    });
    const kept = entry(entries, "left");
    assert.equal(kept.status, "excluded");
  });

  test("refuses a runtime spec on a workspace sibling that is not workspace:, and names workspace:^", () => {
    const inRepo = (
      name: string,
      stable: string,
      subjects: string[],
      fields: Partial<Manifest> = {},
    ) => ({
      ...source(name, stable, subjects, fields),
      slug: "AntelopeJS/dms-media",
      directory: `packages/${name}`,
    });
    const sibling = inRepo("interface-dms-media", "0.4.0", [
      "feat!: rename the folders",
    ]);
    const elsewhere = source("interface-database", "0.5.0", []);
    const media = inRepo("dms-media", "0.9.0", ["fix: x"], {
      dependencies: {
        "@antelopejs/interface-dms-media": ">=0.4.0 <0.5.0",
        "@antelopejs/interface-database": ">=0.5.0 <0.6.0",
      },
      peerDependencies: {
        "@antelopejs/interface-dms-media": "0.4.1-next.2.gabc1234",
      },
      devDependencies: { "@antelopejs/interface-dms-media": "^0.4.0" },
    });
    const { entries } = plan([media, sibling, elsewhere]);
    assert.deepEqual(entry(entries, "dms-media"), {
      status: "refused",
      source: media,
      reasons: [
        "depends on @antelopejs/interface-dms-media@>=0.4.0 <0.5.0, a sibling of its workspace it must name as workspace:^",
        "depends on @antelopejs/interface-dms-media@0.4.1-next.2.gabc1234, a sibling of its workspace it must name as workspace:^",
      ],
    });
    assert.ok(
      renderPlan(plan([media, sibling, elsewhere])).includes(
        [
          `2. @antelopejs/dms-media refused  AntelopeJS/dms-media:packages/dms-media@${at("dms-media")}`,
          "     depends on @antelopejs/interface-dms-media@>=0.4.0 <0.5.0, a sibling of its workspace it must name as workspace:^",
        ].join("\n"),
      ),
    );
  });
});

describe("computePlan pins a sibling's run would overwrite", () => {
  const dependency = source("dep", "0.4.2", ["fix: trim"]);
  const member = (name: string, sha: string) => ({
    ...source(name, "1.0.0", ["fix: use dep"], {
      dependencies: { "@antelopejs/dep": `0.4.3-next.2.g${sha}` },
    }),
    slug: "AntelopeJS/workspace",
    directory: `packages/${name}`,
  });
  const merged = member("merged", "abc1234");
  const unmerged = member("unmerged", "def5678");
  const dependent = source("app", "1.0.0", ["fix: x"], {
    dependencies: { "@antelopejs/merged": "1.0.1-next.4.gabc1234" },
  });
  const reason =
    "moves each pin on @antelopejs/dep in AntelopeJS/workspace, but @antelopejs/unmerged pins 0.4.3-next.2.gdef5678, whose main does not contain commit def5678";

  test("refuses the release of a package whose run would move a pin its sibling cannot move, and what pins it", () => {
    for (const exclude of [[], ["@antelopejs/unmerged"]]) {
      const { entries } = plan(
        [dependency, merged, unmerged, dependent],
        exclude,
        (_name, sha) => sha !== "def5678",
      );
      assert.equal(entry(entries, "dep").status, "release");
      const refused = entry(entries, "merged");
      assert.deepEqual(refused.status === "refused" && refused.reasons, [
        reason,
      ]);
      const app = entry(entries, "app");
      assert.deepEqual(app.status === "refused" && app.reasons, [
        "depends on preview @antelopejs/merged@1.0.1-next.4.gabc1234, which is refused",
      ]);
    }
  });

  test("releases both siblings once the default branch holds each pinned commit", () => {
    const { entries } = plan([dependency, merged, unmerged]);
    assert.deepEqual(
      ["merged", "unmerged"].map((name) => entry(entries, name).status),
      ["release", "release"],
    );
  });
});

describe("computePlan order, levels and preview pins", () => {
  test("orders dependencies before their dependents whatever the input order", () => {
    const { entries } = plan([dmsDatabase, mongodb, interfaceDatabase]);
    assert.deepEqual(names(entries), [
      "interface-database",
      "mongodb",
      "dms-database",
    ]);
  });

  test("bumps a breaking change to the next minor and anything else to the next patch", () => {
    const { entries } = plan([interfaceDatabase, mongodb, dmsDatabase]);
    assert.deepEqual(
      entries.map((candidate) =>
        candidate.status === "release"
          ? [candidate.from, candidate.to, candidate.level]
          : candidate.status,
      ),
      [
        ["0.4.2", "0.5.0", "minor"],
        ["1.8.6", "1.8.7", "patch"],
        ["0.5.3", "0.5.4", "patch"],
      ],
    );
  });

  test("never bumps the major, and a first release ships the manifest version", () => {
    const stable = source("core", "1.8.6", ["feat!: break everything"]);
    const fresh = source("fresh", null, ["feat: start"], {
      version: "0.2.0-next.1.gabc1234",
    });
    const versions = plan([stable, fresh]).entries.map((candidate) =>
      candidate.status === "release"
        ? [candidate.from, candidate.to]
        : candidate.status,
    );
    assert.deepEqual(versions, [
      ["1.8.6", "1.9.0"],
      [null, "0.2.0"],
    ]);
  });

  test("replaces a preview pin with the range of the version planned for its dependency", () => {
    const { entries } = plan([interfaceDatabase, mongodb, dmsDatabase]);
    const mongo = entry(entries, "mongodb");
    const dms = entry(entries, "dms-database");
    assert.equal(
      mongo.status === "release" &&
        mongo.ranges["@antelopejs/interface-database"],
      ">=0.5.0 <0.6.0",
    );
    assert.equal(
      dms.status === "release" && dms.ranges["@antelopejs/mongodb"],
      ">=1.8.7 <1.9.0",
    );
  });
});
