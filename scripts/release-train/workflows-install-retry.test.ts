import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import { root, runStep, text, workflowText } from "./workflows-helpers.ts";

const NOT_FOUND =
  "ERR_PNPM_FETCH_404  GET https://registry.npmjs.org/@antelopejs%2Fdms-frontend: Not Found - 404";

function registry(name: string, failures: number, message: string) {
  const bin = join(root, `registry-${name}`);
  mkdirSync(bin);
  const calls = join(bin, "calls");
  const counter = join(bin, "count");
  writeFileSync(counter, "0");
  writeFileSync(
    join(bin, "pnpm"),
    [
      "#!/bin/sh",
      `echo "$@" >> '${calls}'`,
      `count=$(( $(cat '${counter}') + 1 ))`,
      `echo $count > '${counter}'`,
      `if [ $count -le ${failures} ]; then echo '${message}' >&2; exit 1; fi`,
      "echo installed",
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "pnpm"), 0o755);
  return { bin, calls };
}

function install(
  name: string,
  failures: number,
  message: string,
): ReturnType<typeof runStep> & { calls: string[] } {
  const { bin, calls } = registry(name, failures, message);
  const result = runStep(text, "Install dependencies", root, {
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    MODE: "stable",
    RANGES_APPLIED: "false",
    INSTALL_RETRY_SECONDS: "0",
  });
  return {
    ...result,
    calls:
      result.status === 0 || failures > 0
        ? readText(calls).trimEnd().split("\n")
        : [],
  };
}

describe("release-npm.yml", () => {
  test("Install dependencies retries while npm does not serve a just-published dependency yet", () => {
    const result = install("404-then-200", 2, NOT_FOUND);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.calls, [
      "install --frozen-lockfile",
      "install --frozen-lockfile",
      "install --frozen-lockfile",
    ]);
  });

  test("Install dependencies fails after eight attempts when npm keeps answering 404", () => {
    const result = install("always-404", 99, NOT_FOUND);
    assert.notEqual(result.status, 0);
    assert.equal(result.calls.length, 8);
  });

  test("Install dependencies does not retry a failure that is not a missing version", () => {
    const result = install(
      "other-failure",
      99,
      "ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with frozen-lockfile",
    );
    assert.notEqual(result.status, 0);
    assert.equal(result.calls.length, 1);
  });
});

describe("ci-node.yml", () => {
  test("every checkout ends a fetch that receives nothing, so a job added without the limit cannot wait minutes for one", () => {
    const checkouts = workflowText("ci-node.yml")
      .split(/^ {6}- /m)
      .filter((step) => step.includes("uses: actions/checkout@"));
    assert.notEqual(checkouts.length, 0);
    for (const step of checkouts) {
      assert.match(step, /^ {10}GIT_HTTP_LOW_SPEED_LIMIT: 1000$/m);
      assert.match(step, /^ {10}GIT_HTTP_LOW_SPEED_TIME: 30$/m);
    }
  });
});
