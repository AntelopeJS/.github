import { gateNeeds } from "./helpers/ci-node-gate.ts";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import {
  evaluate,
  interpolate,
  root,
  runStep,
  stepOf,
  workflowText,
} from "./workflows-helpers.ts";
import { ciNode, jobText } from "./workflows-ci-node-legs.ts";

describe("next-sync.yml", () => {
  const sync = workflowText("next-sync.yml");

  test("pushes with the app token when both app secrets are set, and fails otherwise", () => {
    const mint =
      /^ {8}if: (.*)$/m.exec(stepOf(sync, "Create the push token"))?.[1] ?? "";
    const pusher = /^ {10}TOKEN: (.*)$/m.exec(stepOf(sync, "Merge"))?.[1] ?? "";
    const run = (secrets: Record<string, string>) => {
      const result = runStep(sync, "Pick the push credentials", root, {
        RELEASE_APP_ID: "",
        RELEASE_APP_PRIVATE_KEY: "",
        ...secrets,
      });
      const app = /^app=(.*)$/m.exec(result.outputs)?.[1] ?? "";
      const minted =
        evaluate(mint, { steps: { credentials: { outputs: { app } } } }) ===
        true;
      return [
        result.status,
        interpolate(pusher, {
          steps: { token: { outputs: { token: minted ? "app-token" : "" } } },
        }),
        result.stdout.split(" ")[0],
      ];
    };
    assert.deepEqual(
      run({ RELEASE_APP_ID: "1", RELEASE_APP_PRIVATE_KEY: "key" }),
      [0, "app-token", ""],
    );
    assert.deepEqual(run({ RELEASE_APP_ID: "1" }), [
      1,
      "",
      "::error::RELEASE_APP_ID",
    ]);
    assert.deepEqual(run({ RELEASE_APP_PRIVATE_KEY: "key" }), [
      1,
      "",
      "::error::RELEASE_APP_ID",
    ]);
    assert.deepEqual(run({}), [1, "", "::error::RELEASE_APP_ID"]);
  });
});

describe("ci-node.yml verdict", () => {
  const key = (job: string, name: string): string =>
    new RegExp(`^ {4}${name}: (.*)$`, "m").exec(jobText(job))?.[1] ?? "";

  test("the gate is the job named checks: it needs every other job, runs unless the run was cancelled, and there is no verdict job after it", () => {
    assert.doesNotMatch(
      ciNode,
      /^ {2}verdict:$/m,
      "a second reporting job is a second queue hop on the pool for a run that is already decided",
    );
    assert.equal(
      key("gate", "name"),
      "checks",
      "every ruleset requires ci / checks",
    );
    assert.match(
      jobText("gate"),
      gateNeeds,
      "the gate waits for every other job",
    );
    assert.equal(
      key("gate", "if"),
      "${{ !cancelled() }}",
      "not always(): a job that runs after a cancel waits for a runner of the pool",
    );
    const fail = stepOf(
      ciNode,
      "Fail when a job failed, was cancelled or did not run",
    );
    assert.match(
      fail,
      /NEEDS: \$\{\{ toJSON\(needs\) \}\}/,
      "the step reads every need's result and names the failed ones",
    );
  });

  test("a job that a run can skip has a constant name, which GitHub shows as is, and only the gate is named checks", () => {
    const jobs = [
      ...ciNode
        .slice(ciNode.indexOf("\njobs:\n"))
        .matchAll(/^ {2}([\w-]+):$/gm),
    ].map(([, id]) => id ?? "");
    assert.deepEqual(jobs, [
      "eligibility",
      "shards",
      "node",
      "stress",
      "formal",
      "e2e-suite",
      "e2e",
      "e2e-report",
      "rehearsal-plan",
      "rehearsal",
      "gate",
    ]);
    for (const job of jobs.filter((id) => id !== "node")) {
      assert.doesNotMatch(
        key(job, "name"),
        /\$\{\{/,
        `${job}: GitHub never evaluates the name of a skipped job, and shows its expression`,
      );
      assert.ok(
        job === "gate" || key(job, "name") !== "checks",
        `${job} would report a second ci / checks`,
      );
    }
    assert.equal(
      key("node", "if"),
      "${{ !cancelled() && needs.eligibility.result != 'failure' && needs.shards.result != 'failure' }}",
      "a leg skips only in a run that a failed need already fails, or in a cancelled run",
    );
    const names = ["ubuntu-latest", "windows-latest"].flatMap((os) =>
      ["", "24"].flatMap((version) =>
        ["all", "checks", "test", "extra"].flatMap((part) =>
          ["", "1/2"].map((shard) =>
            evaluate(key("node", "name"), {
              matrix: { os, "node-version": version, part, shard },
            }),
          ),
        ),
      ),
    );
    assert.ok(
      names.includes("Node .nvmrc") &&
        names.includes("Test 24 on Windows") &&
        names.includes("Extra .nvmrc 1/2"),
      JSON.stringify(names),
    );
    assert.ok(!names.includes("checks"), "a leg never reports ci / checks");
  });
});

test("the starter workflow is the frozen caller that antelopejs-sync writes", () => {
  const template = readText(
    new URL("../../workflow-templates/npm-release.yml", import.meta.url),
  );
  assert.equal(
    template,
    readText(new URL("./frozen-caller.yml", import.meta.url)),
  );
});

test("the README caller example is the starter workflow", () => {
  const readme = readText(new URL("../../README.md", import.meta.url));
  const section = readme.slice(readme.indexOf("### Caller workflow"));
  const example = /```yaml\n([\s\S]*?)```/.exec(section)?.[1];
  assert.equal(
    example,
    readText(
      new URL("../../workflow-templates/npm-release.yml", import.meta.url),
    ),
  );
});

test("the README job of a repository with several packages runs on a dispatch that names its package, and on a preview dispatch that names none", () => {
  const readme = readText(new URL("../../README.md", import.meta.url));
  const section = readme.slice(readme.indexOf("\n## pnpm workspaces\n"));
  const example = /```yaml\n([\s\S]*?)```/.exec(section)?.[1] ?? "";
  const condition = /^ {4}if: (.*)$/m.exec(example)?.[1] ?? "";
  const runs = (directory: string, preview: boolean) =>
    evaluate(condition, {
      github: { event_name: "workflow_dispatch" },
      inputs: { "package-directory": directory, preview },
    });
  assert.equal(runs("packages/dms-automation", false), true);
  assert.equal(runs("", true), true);
  assert.equal(runs("packages/other", true), false);
  assert.equal(runs("", false), false);
  assert.match(example, /^ {6}preview: \$\{\{ inputs\.preview == true \}\}$/m);
});
