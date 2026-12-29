import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import {
  evaluate,
  interpolate,
  root,
  runStep,
  stepOf,
  stubs,
  workflowText,
} from "./workflows-helpers.ts";
import { ciNode, jobText } from "./workflows-ci-node-legs.ts";

describe("next-sync.yml", () => {
  const sync = workflowText("next-sync.yml");

  test("pushes with the app token when both app secrets are set, and fails otherwise", () => {
    assert.doesNotMatch(
      stepOf(sync, "Create the push token"),
      /^ {8}if:/m,
      "runs directly once Pick the push credentials succeeds",
    );
    const pusher = /^ {10}TOKEN: (.*)$/m.exec(stepOf(sync, "Merge"))?.[1] ?? "";
    const run = (secrets: Record<string, string>) => {
      const result = runStep(sync, "Pick the push credentials", root, {
        RELEASE_APP_ID: "",
        RELEASE_APP_PRIVATE_KEY: "",
        ...secrets,
      });
      return [
        result.status,
        interpolate(pusher, {
          steps: {
            token: {
              outputs: { token: result.status === 0 ? "app-token" : "" },
            },
          },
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
  const jobIds = [
    ...ciNode.slice(ciNode.indexOf("\njobs:\n")).matchAll(/^ {2}([\w-]+):$/gm),
  ].map(([, id]) => id ?? "");

  test("the gate is the job named checks: it needs every other job and runs unless the run was cancelled", () => {
    assert.equal(
      key("gate", "name"),
      "checks",
      "every ruleset requires ci / checks",
    );
    const needed = (
      /^ {4}needs:\s*\[([\s\S]*?)\]/m.exec(jobText("gate"))?.[1] ?? ""
    )
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    assert.deepEqual(
      needed,
      jobIds.filter((id) => id !== "gate"),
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
    assert.deepEqual(jobIds, [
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
    for (const job of jobIds.filter((id) => id !== "node")) {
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

describe("ci-node.yml compose services", () => {
  test("node and stress start compose services with the resolved file path, propagate failure, and fail on a missing file", () => {
    const dir = join(root, "compose-services");
    mkdirSync(join(dir, ".github"), { recursive: true });
    const compose = join(dir, ".github", "compose.yml");
    writeFileSync(compose, "services: {}\n");
    const log = join(root, "docker-compose.log");
    const bin = stubs("docker-bin", {
      docker: [
        "#!/bin/sh",
        `printf '%s\\n' "$*" >> '${log}'`,
        'exit "${DOCKER_EXIT:-0}"',
      ],
    });
    const runServices = (job: string, file: string, dockerExit = "0") => {
      const body = jobText(job);
      const temp = join(
        root,
        `services-${job}-${dockerExit}-${file.replace(/[^a-z0-9]/gi, "_")}`,
      );
      mkdirSync(temp, { recursive: true });
      const env = {
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        RUNNER_TEMP: temp,
        GITHUB_WORKSPACE: dir,
        SERVICES_COMPOSE_FILE: file,
        DOCKER_EXIT: dockerExit,
      };
      const names = [
        ...body.matchAll(/^ {6}- name: (Start services[^\n]*)$/gm),
      ].map(([, name = ""]) => name);
      assert.ok(names.length > 0, job);
      let last = runStep(body, names[0], dir, env);
      for (const name of names.slice(1)) {
        if (last.status !== 0) break;
        last = runStep(body, name, dir, env);
      }
      return last;
    };
    const expected = `compose -f ${realpathSync(compose)} up -d --wait`;
    for (const job of ["node", "stress"]) {
      writeFileSync(log, "");
      const ok = runServices(job, ".github/compose.yml", "0");
      assert.equal(ok.status, 0, `${job}: ${ok.stderr}`);
      assert.equal(readText(log).trim(), expected, job);

      const failed = runServices(job, ".github/compose.yml", "1");
      assert.notEqual(
        failed.status,
        0,
        `${job} propagates docker compose failure`,
      );

      const missing = runServices(job, ".github/missing.yml", "0");
      assert.notEqual(missing.status, 0, `${job} rejects missing compose file`);
    }
  });
});
