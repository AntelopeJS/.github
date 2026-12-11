import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  commit,
  commits,
  dispatches,
  dms,
  fakeSystem,
  git,
  interfaceDatabase,
  manifest,
  mongodb,
  repository,
  short,
} from "./fixtures.ts";
import { main } from "./train.ts";

describe("go refusals and retries", () => {
  test("ends with what it published and what the plan refused", () => {
    const { system, output } = fakeSystem();
    assert.equal(
      main(
        [
          "go",
          "--exclude",
          "@antelopejs/interface-database",
          interfaceDatabase,
          mongodb,
          `${dms}:packages/automation`,
        ],
        system,
      ),
      0,
    );
    assert.match(
      output(),
      /\npublished @antelopejs\/dms-automation 0\.11\.2  \S+\nPublished: @antelopejs\/dms-automation 0\.11\.2\.\nRefused, not published: @antelopejs\/mongodb\.\n$/,
    );
  });

  test("dispatches nothing for a package whose runtime preview pin cannot move, when its dependency is left out or its main lacks the commit", () => {
    const excluded = fakeSystem();
    assert.equal(
      main(
        [
          "go",
          "--exclude",
          "@antelopejs/interface-database",
          interfaceDatabase,
          mongodb,
        ],
        excluded.system,
      ),
      0,
    );
    assert.deepEqual(dispatches(excluded.calls), []);
    assert.ok(
      excluded
        .output()
        .includes(
          `     depends on preview @antelopejs/interface-database@0.4.3-next.12.g${short(commits.cursor)}, which is not in this release\n`,
        ),
      excluded.output(),
    );
    assert.ok(
      excluded
        .output()
        .endsWith(
          "Published: nothing.\nRefused, not published: @antelopejs/mongodb.\n",
        ),
      excluded.output(),
    );

    const lacking = repository("go-lacking", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("go-lacking", "0.1.0"),
      });
      git(path, "tag", "v0.1.0");
      commit(path, "fix: retry with the feed", {
        "package.json": manifest("go-lacking", "0.1.0", {
          peerDependencies: {
            "@antelopejs/mongodb": `1.8.7-next.41.g${short(commits.later)}`,
          },
        }),
      });
    });
    const missing = fakeSystem();
    assert.equal(
      main(["go", interfaceDatabase, mongodb, lacking], missing.system),
      0,
      missing.errors(),
    );
    assert.deepEqual(
      dispatches(missing.calls).map(([repo]) => repo),
      ["AntelopeJS/interface-database", "AntelopeJS/mongodb"],
    );
    assert.ok(
      missing
        .output()
        .includes(
          `     depends on preview @antelopejs/mongodb@1.8.7-next.41.g${short(commits.later)}, whose main does not contain commit ${short(commits.later)}\n`,
        ),
      missing.output(),
    );
    assert.ok(
      missing
        .output()
        .endsWith("Refused, not published: @antelopejs/go-lacking.\n"),
      missing.output(),
    );
  });
});

describe("go runs gh cannot read", () => {
  test("retries a run gh cannot read up to 8 times in a row", () => {
    const fails = (count: number): "fail"[] =>
      Array.from({ length: count }, () => "fail" as const);
    const { system, output } = fakeSystem(
      {},
      {
        views: {
          "AntelopeJS/interface-database": [
            ...fails(8),
            "running",
            ...fails(8),
          ],
        },
      },
    );
    assert.equal(main(["go", interfaceDatabase], system), 0);
    assert.match(
      output(),
      /\npublished @antelopejs\/interface-database 0\.5\.0  https:\/\/github\.com\/AntelopeJS\/interface-database\/actions\/runs\/100\n/,
    );
  });

  test("follows the run a dispatch printed, whatever the list of runs shows", () => {
    const { system, calls, output } = fakeSystem(
      {},
      { prints: true, blind: true },
    );
    assert.equal(main(["go", interfaceDatabase, mongodb], system), 0);
    assert.match(
      output(),
      /\npublished @antelopejs\/interface-database 0\.5\.0  https:\/\/github\.com\/AntelopeJS\/interface-database\/actions\/runs\/100\n/,
    );
    assert.match(
      output(),
      /\npublished @antelopejs\/mongodb 1\.8\.7  https:\/\/github\.com\/AntelopeJS\/mongodb\/actions\/runs\/101\n/,
    );
    assert.equal(
      calls.filter((args) => args[0] === "run" && args[1] === "list").length,
      2,
    );
  });

  test("a run gh cannot read 9 times in a row is unknown, and so is a dispatch with no run", () => {
    const fails = Array.from({ length: 9 }, () => "fail" as const);
    const unread = fakeSystem(
      {},
      { views: { "AntelopeJS/interface-database": fails } },
    );
    assert.equal(main(["go", interfaceDatabase, mongodb], unread.system), 1);
    assert.equal(
      unread.sleeps.filter((milliseconds) => milliseconds === 15_000).length,
      8,
    );
    assert.deepEqual(
      dispatches(unread.calls).map(([repo]) => repo),
      ["AntelopeJS/interface-database"],
    );
    assert.equal(
      unread.errors(),
      [
        "unknown @antelopejs/interface-database 0.5.0, gh run view failed 9 times in a row",
        "Published: nothing.",
        "Not published: @antelopejs/mongodb 1.8.7.",
        "Unknown: @antelopejs/interface-database 0.5.0 (https://github.com/AntelopeJS/interface-database/actions/runs/100).",
        "Check that run before you run go again.",
        "",
      ].join("\n"),
    );

    const lost = fakeSystem({ "AntelopeJS/mongodb": "lost" });
    assert.equal(main(["go", interfaceDatabase, mongodb], lost.system), 1);
    assert.equal(
      lost.errors(),
      [
        "unknown @antelopejs/mongodb 1.8.7, no release.yml run appeared after the dispatch",
        "Published: @antelopejs/interface-database 0.5.0.",
        "Not published: nothing.",
        "Unknown: @antelopejs/mongodb 1.8.7 (https://github.com/AntelopeJS/mongodb/actions).",
        "Check that run before you run go again.",
        "",
      ].join("\n"),
    );
  });
});
