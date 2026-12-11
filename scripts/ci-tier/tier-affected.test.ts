import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mergeGroup, other } from "./helpers/harness.ts";
import {
  pull,
  runPullRequestTests,
  single,
  workspace,
} from "./helpers/tier-affected.ts";

describe("the affected tests", () => {
  test("a pull request that touches a package runs the tests of that package and of its dependents only", () => {
    const { run, calls } = runPullRequestTests(
      workspace("affected-package", ["packages/a/src/index.js"]),
      pull,
    );
    assert.deepEqual(
      calls,
      ["a", "b"],
      "c has no link to a, d has no test script, the root test script stays out",
    );
    assert.match(
      run.summary,
      /^Tests: `pnpm --filter \.\.\.\[[0-9a-f]{40}\] --workspace-concurrency=1 run test`$/m,
      "the primary leg names the command",
    );
  });

  test("a pull request that touches a package without a test script runs nothing and passes", () => {
    const { calls } = runPullRequestTests(
      workspace("affected-no-script", ["packages/d/src/index.js"]),
      pull,
    );
    assert.deepEqual(calls, []);
  });

  test("a pull request that touches a file outside the packages runs the root test script", () => {
    const { calls } = runPullRequestTests(
      workspace("affected-root-file", ["scripts/x.mjs"]),
      pull,
    );
    assert.deepEqual(calls, ["root"]);
  });

  const singles = [
    {
      name: "vitest receives the changed-file option",
      script: "vitest run",
      expected: (base: string) => [`vitest run --changed=${base}`],
    },
    {
      name: "jest receives the changed-file option",
      script: "jest",
      expected: (base: string) => [`jest --changedSince=${base}`],
    },
    {
      name: "mocha has no changed-file mode, so the whole script runs",
      script: "mocha",
      expected: () => ["mocha"],
    },
    {
      name: "a compound script runs whole",
      script: 'vitest run && echo done >> "$TEST_LOG"',
      expected: () => ["done", "vitest run"],
    },
    {
      name: "a script with an environment prefix runs whole",
      script: "FORCE_COLOR=0 vitest run",
      expected: () => ["vitest run"],
    },
  ];
  singles.forEach(({ name, script, expected }, index) => {
    test(`in a single package, ${name}`, () => {
      const { calls, base } = runPullRequestTests(
        single(`affected-single-${index}`, script),
        pull,
      );
      assert.deepEqual(calls, expected(base));
    });
  });

  const full = [
    { name: "the merge queue", github: mergeGroup, affectedTests: "true" },
    {
      name: "the nightly run",
      github: other("schedule", "main"),
      affectedTests: "true",
    },
    {
      name: "a pull request without affected-tests",
      github: pull,
      affectedTests: "false",
    },
  ];
  full.forEach(({ name, github, affectedTests }, index) => {
    test(`${name} runs the whole root test script on a workspace`, () => {
      const { run, calls } = runPullRequestTests(
        workspace(`affected-full-${index}`, ["packages/a/src/index.js"]),
        github,
        affectedTests,
      );
      assert.deepEqual(calls, ["root"]);
      assert.equal(
        run.summary,
        "",
        "the summary names no command when the whole suite runs",
      );
    });
  });
});
