import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  dispatches,
  dms,
  dmsDatabase,
  expectedPlan,
  fakeSystem,
  interfaceDatabase,
  mongodb,
  tip,
} from "./fixtures.ts";
import { main } from "./train.ts";

describe("go dispatch", () => {
  test("dispatches each release in dependency order and waits for each run", () => {
    const { system, output, calls } = fakeSystem();
    const status = main(
      [
        "go",
        dmsDatabase,
        mongodb,
        interfaceDatabase,
        `${dms}:packages/automation`,
      ],
      system,
    );
    assert.equal(status, 0);
    assert.deepEqual(dispatches(calls), [
      [
        "AntelopeJS/interface-database",
        "release-version=0.5.0",
        `release-commit=${tip(interfaceDatabase)}`,
        "dependency-ranges={}",
      ],
      [
        "AntelopeJS/mongodb",
        "release-version=1.8.7",
        `release-commit=${tip(mongodb)}`,
        'dependency-ranges={"@antelopejs/interface-database":">=0.5.0 <0.6.0"}',
      ],
      [
        "AntelopeJS/dms-database",
        `release-commit=${tip(dmsDatabase)}`,
        'dependency-ranges={"@antelopejs/mongodb":">=1.8.7 <1.9.0"}',
      ],
      [
        "AntelopeJS/dms",
        "release-version=0.11.2",
        `release-commit=${tip(dms)}`,
        "dependency-ranges={}",
        "package-directory=packages/automation",
      ],
    ]);
    assert.ok(
      calls
        .filter((args) => args[0] === "workflow")
        .every((args) => args[6] === "main"),
    );
    assert.equal(
      output(),
      `${expectedPlan()}published @antelopejs/interface-database 0.5.0  https://github.com/AntelopeJS/interface-database/actions/runs/100\n` +
        "published @antelopejs/mongodb 1.8.7  https://github.com/AntelopeJS/mongodb/actions/runs/101\n" +
        "repinned @antelopejs/dms-database previews  https://github.com/AntelopeJS/dms-database/actions/runs/102\n" +
        "published @antelopejs/dms-automation 0.11.2  https://github.com/AntelopeJS/dms/actions/runs/103\n" +
        "Published: @antelopejs/interface-database 0.5.0, @antelopejs/mongodb 1.8.7, @antelopejs/dms-automation 0.11.2.\n" +
        "Repinned, not published: @antelopejs/dms-database.\n",
    );
  });

  test("stops at the first run that does not succeed and names what is left", () => {
    const { system, calls, errors } = fakeSystem({
      "AntelopeJS/mongodb": "failure",
    });
    const status = main(
      ["go", interfaceDatabase, mongodb, dmsDatabase],
      system,
    );
    assert.equal(status, 1);
    assert.deepEqual(
      dispatches(calls).map(([repo]) => repo),
      ["AntelopeJS/interface-database", "AntelopeJS/mongodb"],
    );
    assert.equal(
      errors(),
      [
        "failed @antelopejs/mongodb 1.8.7 (failure)  https://github.com/AntelopeJS/mongodb/actions/runs/101",
        "Published: @antelopejs/interface-database 0.5.0.",
        "Not published: @antelopejs/mongodb 1.8.7, @antelopejs/dms-database previews.",
        "Fix the failure, then run go again to continue.",
        "",
      ].join("\n"),
    );
  });

  test("a failed run whose version npm holds is reported as published, and the train stops", () => {
    const { system, errors } = fakeSystem(
      { "AntelopeJS/mongodb": "failure" },
      { npm: { "@antelopejs/mongodb@1.8.7": "1.8.7" } },
    );
    assert.equal(
      main(["go", interfaceDatabase, mongodb, dmsDatabase], system),
      1,
    );
    assert.equal(
      errors(),
      [
        "failed @antelopejs/mongodb 1.8.7 after npm published it (failure)  https://github.com/AntelopeJS/mongodb/actions/runs/101",
        "Published: @antelopejs/interface-database 0.5.0, @antelopejs/mongodb 1.8.7.",
        "Not published: @antelopejs/dms-database previews.",
        "Run go again: the stable run writes the release commit, tag and GitHub release of @antelopejs/mongodb 1.8.7 without publishing it again, then the train continues. If its tag is on the default branch already, only its GitHub release is missing. If that run cannot finish the release because npm holds the version from another commit, a merge landed between the publish and the push: merge the release commit by pull request, then push its tag.",
        "",
      ].join("\n"),
    );
  });
});

describe("go failed runs npm shows late", () => {
  test("a version npm shows minutes after its run failed is reported as published", () => {
    const { system, sleeps, errors } = fakeSystem({
      "AntelopeJS/interface-database": "failure",
    });
    let polls = 0;
    const late: typeof system = {
      ...system,
      run: (command, args, options) => {
        if (command !== "npm") return system.run(command, args, options);
        polls += 1;
        return polls < 4
          ? { status: 1, stdout: "", stderr: "npm error code E404" }
          : { status: 0, stdout: "0.5.0\n", stderr: "" };
      },
    };
    assert.equal(main(["go", interfaceDatabase], late), 1);
    assert.match(
      errors(),
      /^failed @antelopejs\/interface-database 0\.5\.0 after npm published it .*\nPublished: @antelopejs\/interface-database 0\.5\.0\.\n/,
    );
    assert.deepEqual(sleeps.slice(-3), [15_000, 15_000, 15_000]);
  });
});

describe("go failed runs", () => {
  test("a failed repin run published nothing, so the train stops without asking npm", () => {
    const { system, calls, errors } = fakeSystem({
      "AntelopeJS/dms-database": "failure",
    });
    assert.equal(
      main(["go", interfaceDatabase, mongodb, dmsDatabase], system),
      1,
    );
    assert.equal(
      calls.filter(
        (args) =>
          args[0] === "view" && args[1]?.startsWith("@antelopejs/dms-database"),
      ).length,
      0,
    );
    assert.equal(
      errors(),
      [
        "failed @antelopejs/dms-database previews (failure)  https://github.com/AntelopeJS/dms-database/actions/runs/102",
        "Published: @antelopejs/interface-database 0.5.0, @antelopejs/mongodb 1.8.7.",
        "Not published: @antelopejs/dms-database previews.",
        "Fix the failure, then run go again to continue.",
        "",
      ].join("\n"),
    );
  });

  test("a failed run is unknown when npm cannot say whether it holds the version", () => {
    const { system, errors } = fakeSystem(
      { "AntelopeJS/interface-database": "failure" },
      { npm: { "@antelopejs/interface-database@0.5.0": "error" } },
    );
    assert.equal(main(["go", interfaceDatabase], system), 1);
    assert.equal(
      errors(),
      [
        "unknown @antelopejs/interface-database 0.5.0, (failure)  https://github.com/AntelopeJS/interface-database/actions/runs/100, and npm view @antelopejs/interface-database@0.5.0 failed",
        "Published: nothing.",
        "Not published: nothing.",
        "Unknown: @antelopejs/interface-database 0.5.0 (https://github.com/AntelopeJS/interface-database/actions/runs/100).",
        "Check that run before you run go again.",
        "",
      ].join("\n"),
    );
  });

  test("a dispatch that fails stops the train the same way", () => {
    const { system, calls, errors } = fakeSystem({
      "AntelopeJS/interface-database": "rejected",
    });
    assert.equal(main(["go", interfaceDatabase, mongodb], system), 1);
    assert.deepEqual(
      calls.filter((args) => args[0] === "workflow").map((args) => args[4]),
      ["AntelopeJS/interface-database"],
    );
    assert.match(
      errors(),
      /^failed @antelopejs\/interface-database 0\.5\.0 gh workflow run release\.yml .* failed\nfailed\nPublished: nothing\.\nNot published: @antelopejs\/interface-database 0\.5\.0, @antelopejs\/mongodb 1\.8\.7\.\n/,
    );
  });
});
