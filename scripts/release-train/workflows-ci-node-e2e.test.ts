import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import { ciNode, jobText, outputsOf } from "./workflows-ci-node-legs.ts";
import {
  evaluate,
  evaluateStrings,
  root,
  runStep,
  stepOf,
} from "./workflows-helpers.ts";

const ifOf = (job: string): string =>
  (/^ {4}if: (.*)$/m.exec(jobText(job))?.[1] ?? "").replace(
    /!cancelled\(\)/g,
    "true",
  );
const pickStep =
  "Pick the e2e suite from the tier, the draft flag and the labels";
const summary = join(root, "e2e-summary.md");

interface Event {
  tier: string;
  event: string;
  draft?: boolean;
  shards?: string;
}

const pick = ({ tier, event, draft = false, shards = "3" }: Event) => {
  writeFileSync(summary, "");
  const result = runStep(ciNode, pickStep, root, {
    TIER: tier,
    EVENT: event,
    DRAFT: event === "pull_request" ? String(draft) : "",
    SHARDS: shards,
    GITHUB_STEP_SUMMARY: summary,
  });
  return {
    status: result.status,
    stderr: result.stderr,
    outputs: outputsOf(result.outputs),
  };
};

const suiteOf = (event: Event): string => {
  const picked = pick(event);
  assert.equal(picked.status, 0, picked.stderr);
  return picked.outputs.suite ?? "";
};

describe("ci-node.yml e2e job and tiers", () => {
  test("a caller that passes no e2e-script gets no E2E job, and one that passes it gets the suite pick", () => {
    assert.equal(
      evaluate(ifOf("e2e-suite"), { inputs: { "e2e-script": "" } }),
      false,
      "the frozen callers pass nothing and run as before",
    );
    assert.equal(
      evaluate(ifOf("e2e-suite"), { inputs: { "e2e-script": "e2e" } }),
      true,
    );
    const e2e = (result: string, suite: string, eligibility = "skipped") =>
      evaluate(ifOf("e2e"), {
        needs: {
          eligibility: { result: eligibility },
          "e2e-suite": { result, outputs: { suite } },
        },
      });
    assert.equal(e2e("skipped", ""), false);
    assert.equal(e2e("failure", ""), false);
    assert.equal(e2e("success", "none"), false);
    assert.equal(e2e("success", "smoke"), true);
    assert.equal(e2e("success", "full", "success"), true);
    assert.equal(
      e2e("success", "full", "failure"),
      false,
      "a failed eligibility fails the run already",
    );
    for (const job of ["e2e-suite", "e2e", "e2e-report"])
      assert.doesNotMatch(
        /^ {4}name: (.*)$/m.exec(jobText(job))?.[1] ?? "",
        /\$\{\{|^checks$/,
        job,
      );
  });

  test("a draft and the none tier run no e2e test, a ready pull request and a push the @smoke ones, and a full-tier pull request, the merge queue, the nightly and a manual run every one", () => {
    assert.equal(
      suiteOf({ tier: "fast", event: "pull_request", draft: true }),
      "none",
    );
    assert.equal(
      suiteOf({ tier: "full", event: "pull_request", draft: true }),
      "none",
      "a draft runs nothing, whatever its tier",
    );
    assert.equal(
      suiteOf({ tier: "none", event: "pull_request" }),
      "none",
      "a Renovate commit that only records the module locks of a passed run",
    );
    assert.equal(
      suiteOf({ tier: "none", event: "push" }),
      "none",
      "a push to the default branch",
    );
    assert.equal(suiteOf({ tier: "fast", event: "pull_request" }), "smoke");
    assert.equal(
      suiteOf({ tier: "full", event: "pull_request" }),
      "full",
      "a pull request in the full tier, by a lockfile change, the ci:full label or CI_SELECTION full, runs every test",
    );
    assert.equal(suiteOf({ tier: "full", event: "push" }), "smoke");
    assert.equal(suiteOf({ tier: "queue", event: "merge_group" }), "full");
    assert.equal(suiteOf({ tier: "nightly", event: "schedule" }), "full");
    assert.equal(suiteOf({ tier: "full", event: "workflow_dispatch" }), "full");
    assert.equal(
      suiteOf({ tier: "nightly", event: "workflow_dispatch" }),
      "full",
    );
    assert.equal(readText(summary), "Tier `nightly`: e2e suite `full`\n");
  });
});

describe("ci-node.yml e2e shards and suite", () => {
  test("a run of every test splits into e2e-shards E2E jobs, the @smoke ones run in one, and e2e-shards that is not a whole number fails the pick", () => {
    const shards = (event: Event): string[] =>
      evaluateStrings(/^ {8}shard: (.*)$/m.exec(jobText("e2e"))?.[1] ?? "", {
        needs: { "e2e-suite": { outputs: pick(event).outputs } },
      });
    assert.deepEqual(shards({ tier: "queue", event: "merge_group" }), [
      "1/3",
      "2/3",
      "3/3",
    ]);
    assert.deepEqual(
      shards({ tier: "queue", event: "merge_group", shards: "1" }),
      ["1/1"],
    );
    assert.deepEqual(
      shards({ tier: "fast", event: "pull_request", shards: "5" }),
      [""],
    );
    for (const value of ["0", "2.5", "x"]) {
      const result = runStep(ciNode, pickStep, root, {
        TIER: "queue",
        EVENT: "merge_group",
        SHARDS: value,
        GITHUB_STEP_SUMMARY: summary,
      });
      assert.notEqual(result.status, 0, value);
      assert.equal(
        result.stdout,
        `::error::e2e-shards must be a whole number, not ${value}.\n`,
      );
    }
  });

  test("the suite runs the e2e-script with --grep @smoke, or with its shard and a blob report added to the reporters of its config, whose weighted shards need them", () => {
    const bin = join(root, "e2e-bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "pnpm"), '#!/bin/sh\necho "pnpm $*"\n');
    chmodSync(join(bin, "pnpm"), 0o755);
    const run = (suite: string, shard: string): string => {
      const result = runStep(ciNode, "Run the e2e suite", root, {
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        SUITE: suite,
        E2E_SCRIPT: "e2e",
        SHARD: shard,
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    assert.equal(run("smoke", ""), "pnpm run e2e --grep @smoke");
    assert.equal(
      run("full", "2/3"),
      "pnpm run e2e --shard=2/3 --add-reporter=blob",
    );
  });
});

describe("ci-node.yml e2e checks and report", () => {
  test("checks fails when the E2E suite pick or an E2E job the suite runs did not succeed, and passes a green run of every test whose report was skipped", () => {
    const fail =
      /^ {8}if: (.*)$/m.exec(
        stepOf(ciNode, "Fail when a job failed, was cancelled or did not run"),
      )?.[1] ?? "";
    const fails = (
      suite: string,
      results: { pick?: string; e2e: string; report: string },
    ): boolean => {
      const all = {
        eligibility: "skipped",
        shards: "skipped",
        node: "success",
        stress: "skipped",
        formal: "skipped",
        "e2e-suite": results.pick ?? "success",
        e2e: results.e2e,
        "e2e-report": results.report,
      };
      const needs = Object.fromEntries(
        Object.entries(all).map(([job, result]) => [
          job,
          {
            result,
            outputs: job === "e2e-suite" ? { suite } : { tier: "queue" },
          },
        ]),
      );
      return (
        evaluate(
          fail.replaceAll("needs.*.result", JSON.stringify(Object.values(all))),
          { needs },
        ) === true
      );
    };
    assert.equal(
      fails("", { pick: "skipped", e2e: "skipped", report: "skipped" }),
      false,
      "a caller that passes no e2e-script",
    );
    assert.equal(
      fails("", { pick: "failure", e2e: "skipped", report: "skipped" }),
      true,
    );
    assert.equal(
      fails("none", { e2e: "skipped", report: "skipped" }),
      false,
      "a draft",
    );
    assert.equal(fails("smoke", { e2e: "success", report: "skipped" }), false);
    assert.equal(fails("smoke", { e2e: "failure", report: "skipped" }), true);
    assert.equal(
      fails("smoke", { e2e: "skipped", report: "skipped" }),
      true,
      "an E2E job the suite needs that did not run",
    );
    assert.equal(fails("full", { e2e: "success", report: "success" }), false);
    assert.equal(
      fails("full", { e2e: "cancelled", report: "success" }),
      true,
      "a shard that hung past its timeout",
    );
    assert.equal(fails("full", { e2e: "success", report: "failure" }), true);
    assert.equal(fails("full", { e2e: "success", report: "skipped" }), false);
    assert.equal(fails("full", { e2e: "failure", report: "success" }), true);
    assert.equal(fails("full", { e2e: "skipped", report: "skipped" }), true);
  });

  test("the report merges the blob reports of a run of every test when a shard did not succeed, in the nightly and in a manual run, and of no other run", () => {
    const report = (suite: string, e2e: string, event = "merge_group") =>
      evaluate(ifOf("e2e-report"), {
        github: { event_name: event },
        needs: { "e2e-suite": { outputs: { suite } }, e2e: { result: e2e } },
      });
    assert.equal(
      report("full", "failure"),
      true,
      "the report of a failed run names its failed tests",
    );
    assert.equal(
      report("full", "cancelled"),
      true,
      "a shard that hung past its timeout",
    );
    assert.equal(
      report("full", "success"),
      false,
      "the merge queue would wait for a report nobody reads",
    );
    assert.equal(report("full", "success", "pull_request"), false);
    assert.equal(report("full", "success", "schedule"), true);
    assert.equal(report("full", "success", "workflow_dispatch"), true);
    assert.equal(report("full", "skipped"), false);
    assert.equal(report("smoke", "failure"), false);
    assert.match(
      jobText("e2e"),
      /name: ci-node-e2e-blob-report-\$\{\{ strategy\.job-index \}\}/,
    );
    assert.match(jobText("e2e-report"), /pattern: ci-node-e2e-blob-report-\*/);
  });
});
