import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  actionOutputs,
  checkout,
  git,
  leg,
  pullRequest,
  root,
  shallowCheckout,
} from "./helpers/harness.ts";
import { contract, withBase } from "./helpers/tier-contract.ts";

describe("the tier contract", () => {
  contract.forEach((row, index) => {
    test(`${row.name} runs the ${row.expected.tier} tier`, () => {
      const { cwd, base } = checkout(
        `contract-${index}`,
        row.changed ?? ["src/index.ts"],
      );
      assert.deepEqual(
        leg(row.github(base), row.vars ?? {}, row.part ?? "all", cwd),
        withBase(row.expected, base),
      );
    });
  });

  test("a PR whose base is missing from the shallow clone fetches it from origin", () => {
    const { cwd, base } = shallowCheckout("shallow", ["src/index.ts"]);
    assert.deepEqual(leg(pullRequest("main", "feat/x")(base), {}, "all", cwd), {
      tier: "fast",
      base,
      tests: "true",
      "test-base": base,
      work: "true",
    });
    assert.equal(git(cwd, "cat-file", "-t", base), "commit");
  });

  test("a PR without a checkout picks the fast tier, so a job that calls the action before any checkout keeps working", () => {
    const empty = join(root, "no-checkout");
    mkdirSync(empty);
    const base = "0123456789abcdef0123456789abcdef01234567";
    assert.deepEqual(
      actionOutputs(pullRequest("main", "feat/x")(base), {}, empty),
      { tier: "fast", base },
    );
  });
});
