import assert from "node:assert/strict";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { renovate } from "./helpers/module-locks.ts";
import { readText } from "../release-train/helpers/read.ts";
import { renovateSync } from "./helpers/renovate-sync.ts";
import {
  git,
  repoFile,
  repository,
  runStep,
  write,
} from "./helpers/workflow.ts";

const push = repoFile(".github/actions/push-head-branch/action.yml");
const BRANCH = "renovate/bump";

/** Pushes a new commit to an origin that refuses the first `refused` pushes, without waiting for real, after `closed` deleted the head branch. */
function pushRefused(refused: number, closed = false) {
  const dir = repository({ "a.txt": "a\n" });
  const origin = git(dir, "remote", "get-url", "origin");
  const attempts = join(origin, "attempts");
  const headSha = git(dir, "rev-parse", "HEAD");
  if (!closed) git(dir, "push", "-q", "origin", `HEAD:refs/heads/${BRANCH}`);
  write(origin, {
    attempts: "",
    "hooks/pre-receive": `#!/usr/bin/env bash
echo >> "${attempts}"
count=$(wc -l < "${attempts}")
if [ "$count" -le ${refused} ]; then
  echo "403 refused push $count" >&2
  exit 1
fi
`,
  });
  chmodSync(join(origin, "hooks/pre-receive"), 0o755);
  git(dir, "commit", "-qm", "sync", "--allow-empty");
  const bin = join(dir, "node_modules/bin");
  const waits = join(dir, "node_modules/waits");
  write(dir, {
    "node_modules/bin/sleep": `#!/usr/bin/env bash\necho "$1" >> "${waits}"\n`,
    "node_modules/waits": "",
  });
  chmodSync(join(bin, "sleep"), 0o755);

  const result = runStep(push, "Push HEAD to the head branch", dir, {
    GH_TOKEN: "secret",
    GITHUB_REPOSITORY: "AntelopeJS/demo",
    GITHUB_HEAD_REF: BRANCH,
    HEAD_SHA: headSha,
    PATH: `${bin}:${process.env.PATH}`,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.${origin}.insteadOf`,
    GIT_CONFIG_VALUE_0:
      "https://x-access-token:secret@github.com/AntelopeJS/demo.git",
  });

  return {
    ...result,
    attempts: readText(attempts).split("\n").length - 1,
    waits: readText(waits).split("\n").filter(Boolean),
    headSha,
    head: git(dir, "rev-parse", "HEAD"),
    pushed: git(
      origin,
      "for-each-ref",
      "--format=%(objectname)",
      `refs/heads/${BRANCH}`,
    ),
  };
}

describe("push-head-branch action", () => {
  test("ends green when a refused push is accepted on the next try, after a wait", () => {
    const run = pushRefused(1);

    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.attempts, 2);
    assert.deepEqual(run.waits, ["5"]);
    assert.equal(run.pushed, run.head);
  });

  test("ends red with the last error when every push is refused", () => {
    const run = pushRefused(99);

    assert.notEqual(run.status, 0);
    assert.equal(run.attempts, 4);
    assert.deepEqual(run.waits, ["5", "10", "15"]);
    assert.match(run.stderr, /403 refused push 4\b/);
    assert.match(
      run.stdout,
      /::error::The push to renovate\/bump was refused 4 times/,
    );
    assert.equal(run.pushed, run.headSha);
    assert.ok(!`${run.stdout}${run.stderr}`.includes("secret"));
  });

  test("does not bring back a head branch deleted while the job ran", () => {
    const run = pushRefused(0, true);

    assert.notEqual(run.status, 0);
    assert.equal(run.pushed, "");
  });

  test("is how both workflows push with their app token", () => {
    for (const workflow of [renovate, renovateSync]) {
      assert.match(
        workflow,
        /uses: AntelopeJS\/\.github\/\.github\/actions\/push-head-branch@v2\n {8}with:\n {10}token: \$\{\{ steps\.token\.outputs\.token \}\}\n/,
      );
      assert.doesNotMatch(workflow, /git [^\n]*push /);
    }
  });
});
