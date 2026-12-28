import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import {
  commitFiles,
  evaluate,
  evaluateRules,
  interpolate,
  repository,
  root,
  runStep,
  stepOf,
} from "./workflows-helpers.ts";
import { ciNode, jobText } from "./workflows-ci-node-legs.ts";

const formal = jobText("formal");
const pick =
  "Pick the work of this check from the tier and the files it models";
const summary = join(root, "formal-summary.md");
const checkout = repository("formal-checkout", {
  ".agents/skills/formal-a/check.mjs": "a\n",
  "src/a.ts": "a\n",
  "src/b.ts": "b\n",
});

const work = (tier: string, base: string, paths?: string[]): string => {
  writeFileSync(summary, "");
  const result = runStep(ciNode, pick, checkout.directory, {
    TIER: tier,
    BASE: base,
    SKILL: "formal-a",
    PATHS: JSON.stringify(paths ?? null),
    GITHUB_STEP_SUMMARY: summary,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.outputs;
};

describe("ci-node.yml formal checks", () => {
  test("a caller that passes no formal-checks gets no Formal job, and each entry is one Formal leg", () => {
    const gate = (/^ {4}if: (.*)$/m.exec(formal)?.[1] ?? "")
      .replace(/!cancelled\(\)/g, "true")
      .replace(/needs\.eligibility\.result/g, "'skipped'");
    assert.equal(
      evaluate(gate, { inputs: { "formal-checks": "" } }),
      false,
      "the frozen callers pass nothing and run as before",
    );
    assert.equal(
      evaluate(gate, { inputs: { "formal-checks": "[]" } }),
      false,
      "an empty matrix would fail the run",
    );
    assert.equal(
      evaluate(gate, { inputs: { "formal-checks": "[]\n" } }),
      false,
      "a block scalar ends its value with a line break",
    );
    const inputs = {
      "formal-checks":
        '[{"skill": "formal-a"}, {"skill": "formal-b", "paths": ["src/b.ts"], "run": "node b.mjs"}]',
    };
    assert.equal(evaluate(gate, { inputs }), true);
    const include = /^ {8}include: (.*)$/m.exec(formal)?.[1] ?? "";
    assert.equal(
      /^ {4}name: (.*)$/m.exec(formal)?.[1],
      "Formal",
      "GitHub appends each leg's matrix values, as in Formal (formal-a), and shows a skipped Formal as is",
    );
    assert.deepEqual(
      evaluateRules(include, { inputs }).map((matrix) => matrix.skill),
      ["formal-a", "formal-b"],
    );
  });
  test("a fast-tier pull request runs a check only when its skill folder or a file it models changed, and every other tier runs it", () => {
    const base = checkout.sha;
    commitFiles(checkout.directory, "fix: b", { "src/b.ts": "b2\n" });
    assert.equal(work("fast", base, ["src/a.ts"]), "work=false\n");
    assert.equal(
      readText(summary),
      "`formal-a`: skipped, the pull request changes no file it models\n",
    );
    assert.equal(work("fast", base, ["src/a.ts", "src/b.ts"]), "work=true\n");
    assert.equal(
      work("fast", base, [":(glob)src/**/*.ts"]),
      "work=true\n",
      "paths are git pathspecs",
    );
    assert.equal(
      work("fast", base),
      "work=true\n",
      "a check that names no paths runs on every pull request",
    );
    for (const tier of ["full", "queue", "nightly"])
      assert.equal(work(tier, base, ["src/a.ts"]), "work=true\n", tier);
    assert.equal(work("none", "", ["src/a.ts"]), "work=false\n");

    const skillBase = commitFiles(checkout.directory, "docs: readme", {
      "README.md": "x\n",
    });
    commitFiles(checkout.directory, "fix: model", {
      ".agents/skills/formal-a/check.mjs": "a2\n",
    });
    assert.equal(
      work("fast", skillBase, ["src/a.ts"]),
      "work=true\n",
      "a change to the model runs its check",
    );
  });
  test("an entry without a valid skill, or whose paths are not a non-empty list of strings, fails its leg", () => {
    const status = (skill: string, paths: string): number =>
      runStep(ciNode, pick, checkout.directory, {
        TIER: "full",
        BASE: "",
        SKILL: skill,
        PATHS: paths,
        GITHUB_STEP_SUMMARY: summary,
      }).status;
    assert.equal(status("formal-a", '["src/a.ts"]'), 0);
    for (const skill of ["", "../formal-a", "formal a", "-x"])
      assert.notEqual(status(skill, "null"), 0, skill);
    for (const paths of [
      '"src/a.ts"',
      "[]",
      "[1]",
      '[""]',
      '["src/a.ts\\nsrc/b.ts"]',
      '{"src": "a.ts"}',
    ])
      assert.notEqual(status("formal-a", paths), 0, paths);
  });
});

describe("ci-node.yml formal checks, skills and gate", () => {
  test("a check runs the skill's check.mjs unless run gives the commands, fails on the first failing command, and reports its exit and time", () => {
    const step = stepOf(ciNode, "Run the formal check");
    const commands = /^ {10}COMMANDS: (.*)$/m.exec(step)?.[1] ?? "";
    assert.equal(
      interpolate(commands, { matrix: { skill: "formal-a" } }),
      "node .agents/skills/formal-a/check.mjs",
    );
    assert.equal(
      interpolate(commands, {
        matrix: {
          skill: "formal-a",
          run: "node --test a.test.mjs\nnode a.mjs",
        },
      }),
      "node --test a.test.mjs\nnode a.mjs",
    );
    const run = (lines: string): [number, string] => {
      writeFileSync(summary, "");
      const result = runStep(ciNode, "Run the formal check", root, {
        SKILL: "formal-a",
        COMMANDS: lines,
        GITHUB_STEP_SUMMARY: summary,
      });
      return [
        result.status,
        readText(summary).replace(/ in \d+ s$/m, " in N s"),
      ];
    };
    assert.deepEqual(run("true"), [0, "`formal-a`: exit 0 in N s\n"]);
    assert.deepEqual(run("echo BROKEN OneChargePerPeriod\nexit 1"), [
      1,
      "`formal-a`: exit 1 in N s\n",
    ]);
    assert.deepEqual(run("false\ntrue"), [1, "`formal-a`: exit 1 in N s\n"]);
  });
  test("checks needs every Formal leg and a node job that ran, so a failing formal check or a skipped node job blocks the merge", () => {
    const fail =
      /^ {8}if: (.*)$/m.exec(
        stepOf(ciNode, "Fail when a job failed, was cancelled or did not run"),
      )?.[1] ?? "";
    const fails = (result: string, node = "success"): boolean => {
      const results = {
        eligibility: "skipped",
        shards: "skipped",
        node,
        stress: "skipped",
        formal: result,
        "e2e-suite": "skipped",
        e2e: "skipped",
        "e2e-report": "skipped",
      };
      const needs = Object.fromEntries(
        Object.entries(results).map(([job, value]) => [
          job,
          { result: value, outputs: { tier: "queue" } },
        ]),
      );
      return (
        evaluate(
          fail.replaceAll(
            "needs.*.result",
            JSON.stringify(Object.values(results)),
          ),
          { needs },
        ) === true
      );
    };
    assert.equal(fails("failure"), true);
    assert.equal(
      fails("cancelled"),
      true,
      "a check that hung past its timeout",
    );
    assert.equal(fails("success"), false);
    assert.equal(fails("success", "skipped"), true, "no test ran");
    assert.equal(
      fails("skipped"),
      false,
      "a caller that passes no formal-checks",
    );
  });
});
