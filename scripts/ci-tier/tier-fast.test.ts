import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  checkout,
  ciNode,
  git,
  leg,
  mergeGroup,
  nodeJob,
  pullRequest,
  runStep,
  shallowCheckout,
  succeeded,
} from "./helpers/harness.ts";
import { interpolateAll, step } from "./helpers/workflow.ts";

describe("the fast tier", () => {
  const fastTests = (name: string, changed: string[]): string => {
    const { cwd, base } = checkout(name, changed);
    return leg(pullRequest("main", "feat/x")(base), {}, "all", cwd).tests;
  };

  test("skips the tests for playground content only", () => {
    assert.equal(
      fastTests("playground", [
        "packages/dms/playground/src/app.ts",
        "README.md",
      ]),
      "false",
    );
  });

  test("runs the tests when a checks config changes next to playground content", () => {
    assert.equal(
      fastTests("playground-both", [
        "packages/dms/playground/src/app.ts",
        "packages/dms/playground/checks/client-lint.config.mjs",
      ]),
      "true",
    );
  });
});

test("ci-node.yml calls the ci-tier action at v2", () => {
  const uses = ciNode.filter((line) => line.includes("ci-tier"));
  assert.notEqual(uses.length, 0);
  for (const line of uses)
    assert.equal(
      line.trim(),
      "uses: AntelopeJS/.github/.github/actions/ci-tier@v2",
    );
});

describe("the base branch fetch", () => {
  const cases = [
    { name: "a pull request", github: pullRequest("main", "feat/x")("") },
    { name: "a merge group", github: mergeGroup("") },
  ];
  cases.forEach(({ name, github }, index) => {
    test(`stores origin/main for ${name}`, () => {
      const { cwd } = shallowCheckout(`fetch-${index}`, ["src/index.ts"]);
      git(cwd, "update-ref", "-d", "refs/remotes/origin/main");
      const fetch = step(nodeJob, "Fetch the base branch");
      succeeded(runStep(fetch, cwd, interpolateAll(fetch.env, github)));
      assert.equal(
        git(cwd, "rev-parse", "refs/remotes/origin/main"),
        git(cwd, "ls-remote", "origin", "refs/heads/main").split("\t")[0],
      );
    });
  });
});
