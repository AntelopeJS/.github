import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { jobsOf } from "./verdict.ts";
import { ciVerdict, defaults, verdict } from "./helpers/verdict.ts";

describe("the verdict of a caller", () => {
  test("runs under !cancelled(), so a failed needed job of the caller cannot skip it into a passing required check", () => {
    const [job] = jobsOf(ciVerdict);
    assert.equal(job?.id, "verdict");
    assert.match(job?.condition ?? "", /^\$\{\{\s*!\s*cancelled\(\)\s*\}\}$/);
  });

  test("passes when every job succeeded or was skipped", () => {
    assert.deepEqual(verdict({ ci: "success", "renovate-sync": "skipped" }), {
      status: 0,
      stdout: "",
    });
    assert.deepEqual(verdict({ ci: "skipped" }), { status: 0, stdout: "" });
  });

  test("fails naming each job that failed or was cancelled", () => {
    assert.deepEqual(verdict({ ci: "failure", "renovate-sync": "failure" }), {
      status: 1,
      stdout: "ci: failure\nrenovate-sync: failure\n",
    });
    assert.deepEqual(verdict({ ci: "success", "renovate-sync": "cancelled" }), {
      status: 1,
      stdout: "renovate-sync: cancelled\n",
    });
  });

  test("requires nothing and is no draft when a caller passes neither input", () => {
    assert.deepEqual(defaults(), { REQUIRED: "[]", DRAFT: "false" });
  });

  describe("with draft", () => {
    test("fails when the run is a draft, though every job succeeded", () => {
      assert.deepEqual(verdict({ ci: "success" }, { DRAFT: "true" }), {
        status: 1,
        stdout: "draft: the tier is draft\n",
      });
    });

    test("lists the jobs that failed before the draft", () => {
      assert.deepEqual(verdict({ ci: "failure" }, { DRAFT: "true" }), {
        status: 1,
        stdout: "ci: failure\ndraft: the tier is draft\n",
      });
    });
  });
});
