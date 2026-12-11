import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { Json } from "./json.ts";
import {
  commitFiles,
  evaluateRules,
  repository,
  root,
  runStep,
} from "./workflows-helpers.ts";
import {
  ciNode,
  declaredTestShards,
  inputsOf,
  legs,
  listed,
  names,
  outputsOf,
  runs,
} from "./workflows-ci-node-legs.ts";
import type { Overrides, Picked } from "./workflows-ci-node-legs.ts";

const allCallers = (axes: Record<string, Json[]>): Overrides[] =>
  Object.entries(axes).reduce<Overrides[]>(
    (callers, [input, choices]) =>
      callers.flatMap((caller) =>
        choices.map((choice) => ({ ...caller, [input]: choice })),
      ),
    [{}],
  );
const noExtra = { "extra-commands-job": false, "extra-commands": "" };
describe("ci-node.yml shards", () => {
  test("extra-commands-shards splits the extra-commands job into one job per shard, and the default keeps one", () => {
    assert.deepEqual(legs({}), ["Node .nvmrc", "Extra .nvmrc: shard unset"]);
    assert.deepEqual(legs({ "extra-commands-shards": 3 }), [
      "Node .nvmrc",
      "Extra .nvmrc 1/3: shard 1/3",
      "Extra .nvmrc 2/3: shard 2/3",
      "Extra .nvmrc 3/3: shard 3/3",
    ]);
    assert.deepEqual(
      legs({ "extra-commands-shards": 2, "single-job": false }),
      [
        "Node .nvmrc",
        "Test .nvmrc",
        "Extra .nvmrc 1/2: shard 1/2",
        "Extra .nvmrc 2/2: shard 2/2",
      ],
    );
    assert.deepEqual(
      legs({ "extra-commands-shards": 3, "extra-commands-job": false }),
      ["Node .nvmrc: shard unset"],
    );
    assert.notEqual(
      runStep(ciNode, "List the shards", root, {
        EXTRA_SHARDS: "2.5",
        TEST_SHARDS: "1",
      }).status,
      0,
    );
  });
  test("a caller that passes no test-shards, or 1, gets the jobs it always had", () => {
    assert.equal(declaredTestShards, 1);
    const callers = allCallers({
      "single-job": [true, false],
      "services-compose-file": ["", "docker-compose.yml"],
      "extra-commands-job": [true, false],
      "extra-commands": ["pnpm run e2e", ""],
      "extra-commands-shards": [1, 3],
      "node-versions": ["", "[22, 24]"],
    });
    assert.equal(callers.length, 64);
    for (const caller of callers) {
      assert.deepEqual(
        runs({ ...caller, "test-shards": 1 }),
        runs({ ...caller, "test-shards": undefined }),
        JSON.stringify(caller),
      );
    }

    assert.deepEqual(names(noExtra), ["Node .nvmrc"]);
    assert.deepEqual(runs(noExtra), ["Node .nvmrc: tests shard unset"]);
    assert.deepEqual(runs({ ...noExtra, "single-job": false }), [
      "Node .nvmrc",
      "Test .nvmrc: tests shard unset",
    ]);
    assert.deepEqual(
      runs({
        ...noExtra,
        "services-compose-file": "docker-compose.yml",
        "node-versions": "[22, 24]",
      }),
      [
        "Node 22",
        "Test 22: tests shard unset",
        "Node 24",
        "Test 24: tests shard unset",
      ],
    );
    assert.deepEqual(runs({}), [
      "Node .nvmrc: tests shard unset",
      "Extra .nvmrc: extra shard unset",
    ]);
    assert.deepEqual(runs({ "extra-commands-shards": 3 }), [
      "Node .nvmrc: tests shard unset",
      "Extra .nvmrc 1/3: extra shard 1/3",
      "Extra .nvmrc 2/3: extra shard 2/3",
      "Extra .nvmrc 3/3: extra shard 3/3",
    ]);
    for (const caller of [
      {},
      { "extra-commands-shards": 3, "extra-commands-job": false },
      { "test-shards": 1 },
    ]) {
      assert.equal(
        listed(inputsOf(caller)),
        undefined,
        "no Extra shards job when nothing splits",
      );
    }

    const outputs = listed(inputsOf({ "extra-commands-shards": 3 }));
    assert.equal(outputs?.shards, '["","1/3","2/3","3/3"]');
    const rules = evaluateRules(outputs?.exclude ?? "[]", {}).map(
      (rule) => `${rule.part} ${rule.shard}`,
    );
    assert.deepEqual(rules.sort(), [
      "all 1/3",
      "all 2/3",
      "all 3/3",
      "checks 1/3",
      "checks 2/3",
      "checks 3/3",
      "extra ",
      "test 1/3",
      "test 2/3",
      "test 3/3",
    ]);
  });
});

describe("ci-node.yml test shards", () => {
  test("test-shards splits the tests of each Node version into one job per shard, and the checks run once in their own Node leg", () => {
    const four = { ...noExtra, "node-versions": "[22, 24]", "test-shards": 4 };
    const versions = ["22", "24"];
    assert.deepEqual(
      names(four),
      versions.flatMap((version) => [
        `Node ${version}`,
        ...[1, 2, 3, 4].map((shard) => `Test ${version} ${shard}/4`),
      ]),
    );
    assert.deepEqual(
      runs(four),
      versions.flatMap((version) => [
        `Node ${version}`,
        ...[1, 2, 3, 4].map(
          (shard) => `Test ${version} ${shard}/4: tests shard ${shard}/4`,
        ),
      ]),
    );
    assert.deepEqual(
      runs({ ...four, "single-job": false }),
      runs(four),
      "single-job false changes nothing once the tests are split",
    );
    assert.deepEqual(
      runs({ ...four, "services-compose-file": "docker-compose.yml" }),
      runs(four),
    );
    assert.deepEqual(runs({ ...noExtra, "test-shards": 2 }), [
      "Node .nvmrc",
      "Test .nvmrc 1/2: tests shard 1/2",
      "Test .nvmrc 2/2: tests shard 2/2",
    ]);
  });
  test("test-shards and extra-commands-shards of different counts split their own part only", () => {
    const tests = (count: number): string[] =>
      Array.from(
        { length: count },
        (_, index) =>
          `Test .nvmrc ${index + 1}/${count}: tests shard ${index + 1}/${count}`,
      );
    const extras = (count: number): string[] =>
      Array.from(
        { length: count },
        (_, index) =>
          `Extra .nvmrc ${index + 1}/${count}: extra shard ${index + 1}/${count}`,
      );
    assert.deepEqual(runs({ "test-shards": 4, "extra-commands-shards": 2 }), [
      "Node .nvmrc",
      ...tests(4),
      ...extras(2),
    ]);
    assert.deepEqual(runs({ "test-shards": 2, "extra-commands-shards": 3 }), [
      "Node .nvmrc",
      ...tests(2),
      ...extras(3),
    ]);
    assert.deepEqual(runs({ "test-shards": 3, "extra-commands-shards": 1 }), [
      "Node .nvmrc",
      ...tests(3),
      "Extra .nvmrc: extra shard unset",
    ]);
    assert.deepEqual(
      runs({
        "test-shards": 4,
        "extra-commands-shards": 3,
        "extra-commands-job": false,
      }),
      ["Node .nvmrc: extra shard unset", ...tests(4)],
    );
  });
  test("test-shards that is not a whole number fails the shards step and names the input", () => {
    for (const value of ["2.5", "0", "-1", "", "abc"]) {
      const result = runStep(ciNode, "List the shards", root, {
        EXTRA_SHARDS: "1",
        TEST_SHARDS: value,
      });
      assert.notEqual(result.status, 0, value);
      assert.match(
        result.stdout,
        /^::error::test-shards must be a whole number/,
        value,
      );
    }
    const extra = runStep(ciNode, "List the shards", root, {
      EXTRA_SHARDS: "2.5",
      TEST_SHARDS: "2",
    });
    assert.notEqual(extra.status, 0);
    assert.match(
      extra.stdout,
      /^::error::extra-commands-shards must be a whole number/,
    );
    assert.equal(
      runStep(ciNode, "List the shards", root, {
        EXTRA_SHARDS: "1",
        TEST_SHARDS: "3",
      }).status,
      0,
    );
  });
});

describe("ci-node.yml shards and documentation changes", () => {
  test("a pull request that changes only documentation runs no test shard, and one that changes source runs all of them", () => {
    const summary = join(root, "shards-summary");
    const environment = join(root, "shards-env");
    const checkout = repository("shards-checkout", {
      "README.md": "a\n",
      "docs/guide.md": "a\n",
      "src/a.ts": "a\n",
    });
    const pick = (part: string): Picked => {
      writeFileSync(summary, "");
      writeFileSync(environment, "");
      const result = runStep(
        ciNode,
        "Pick the work of this leg from the tier",
        checkout.directory,
        {
          TIER: "fast",
          BASE: checkout.sha,
          PART: part,
          EVENT: "pull_request",
          NIGHTLY: "false",
          PRIMARY_LEG: "true",
          GITHUB_ENV: environment,
          GITHUB_STEP_SUMMARY: summary,
        },
      );
      assert.equal(result.status, 0, result.stderr);
      const outputs = outputsOf(result.outputs);
      return { work: outputs.work, tests: outputs.tests };
    };
    const split = { ...noExtra, "test-shards": 4 };

    commitFiles(checkout.directory, "docs: readme", {
      "README.md": "b\n",
      "docs/guide.md": "b\n",
      "docs/new.md": "c\n",
    });
    assert.equal(pick("test").work, "false");
    assert.deepEqual(runs(split, pick), [
      "Node .nvmrc",
      "Test .nvmrc 1/4",
      "Test .nvmrc 2/4",
      "Test .nvmrc 3/4",
      "Test .nvmrc 4/4",
    ]);

    commitFiles(checkout.directory, "fix: a", { "src/a.ts": "b\n" });
    assert.equal(pick("test").work, "true");
    assert.deepEqual(runs(split, pick), [
      "Node .nvmrc",
      ...[1, 2, 3, 4].map(
        (shard) => `Test .nvmrc ${shard}/4: tests shard ${shard}/4`,
      ),
    ]);
  });
});
