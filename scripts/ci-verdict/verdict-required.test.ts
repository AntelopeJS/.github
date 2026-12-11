import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { verdict } from "./helpers/verdict.ts";

describe("the verdict of a caller", () => {
  describe("with required", () => {
    const required = (...ids: string[]) => ({ REQUIRED: JSON.stringify(ids) });

    test("passes when every required job succeeded", () => {
      assert.deepEqual(
        verdict(
          { select: "success", vitest: "success", e2e: "skipped" },
          required("select", "vitest"),
        ),
        { status: 0, stdout: "" },
      );
    });

    test("fails naming a required job that was skipped", () => {
      assert.deepEqual(
        verdict(
          { select: "success", vitest: "skipped" },
          required("select", "vitest"),
        ),
        {
          status: 1,
          stdout: "vitest: skipped, required to succeed\n",
        },
      );
    });

    test("passes when a job that is not required was skipped", () => {
      assert.deepEqual(
        verdict(
          { select: "success", e2e: "skipped", integration: "skipped" },
          required("select"),
        ),
        { status: 0, stdout: "" },
      );
    });

    test("fails naming a required job that the verdict does not need", () => {
      assert.deepEqual(
        verdict({ select: "success" }, required("select", "vitest")),
        { status: 1, stdout: "vitest: not in needs, required to succeed\n" },
      );
    });

    test("names a required job that failed or was cancelled once", () => {
      assert.deepEqual(
        verdict(
          { select: "failure", vitest: "cancelled", e2e: "skipped" },
          required("select", "vitest", "e2e"),
        ),
        {
          status: 1,
          stdout:
            "select: failure\nvitest: cancelled\ne2e: skipped, required to succeed\n",
        },
      );
    });

    test("still fails a job that is not required when it failed", () => {
      assert.deepEqual(
        verdict({ select: "success", e2e: "failure" }, required("select")),
        { status: 1, stdout: "e2e: failure\n" },
      );
    });

    test("fails on a value that is not a list of job ids", () => {
      for (const value of ['"select"', '{"select":true}', "{"]) {
        assert.equal(
          verdict({ select: "success" }, { REQUIRED: value }).status !== 0,
          true,
          value,
        );
      }
    });
  });
});
