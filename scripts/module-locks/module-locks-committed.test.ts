import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import { repository, root, runStep, runs, write } from "./helpers/workflow.ts";
import { FAIL, FIND, ciNode, committed, lock } from "./helpers/module-locks.ts";

describe("module-locks-committed action", () => {
  test("passes when the job wrote no lock", () => {
    const dir = repository({
      ...lock("antelope-lock", "@antelopejs/api@1.0.0"),
      "src/index.ts": "",
    });
    write(dir, { "src/index.ts": "changed\n" });

    const find = runStep(committed, FIND, dir);

    assert.equal(find.status, 0, find.stderr);
    assert.equal(find.outputs.recorded, undefined);
  });

  test("fails on a lock the job wrote, and keeps a copy at its path in the repository", () => {
    const dir = repository(
      lock("packages/m/antelope-lock", "@antelopejs/api@1.0.0"),
    );
    write(
      dir,
      lock("packages/m/antelope-lock", "@antelopejs/api@1.1.0", "recorded\n"),
    );

    const find = runStep(committed, FIND, dir);
    const fail = runStep(committed, FAIL, dir, {
      RUNNER_TEMP: join(root, `runner-${runs}`),
    });

    assert.equal(find.status, 0, find.stderr);
    assert.equal(find.outputs.recorded, "true");
    assert.equal(
      readText(
        join(
          find.outputs.copy,
          "packages/m/antelope-lock/@antelopejs/api@1.1.0/pnpm-lock.yaml",
        ),
      ),
      "recorded\n",
    );
    assert.match(find.outputs.name, /^module-locks-/);
    assert.equal(fail.status, 1);
    assert.match(
      fail.stdout,
      /packages\/m\/antelope-lock\/@antelopejs\/api@1\.1\.0\//,
    );
    assert.match(
      fail.stdout,
      /::error::This job wrote module locks that are not committed/,
    );
  });

  test("ci-node.yml runs it only for a caller that asks, so existing callers keep their checks", () => {
    const input = ciNode.slice(ciNode.indexOf("      module-locks:\n"));
    assert.match(
      input,
      /^ {6}module-locks:\n(?: {8}.*\n)*? {8}default: false\n/,
    );
    assert.match(
      ciNode,
      /- name: Check that the module locks are committed\n\s+if: \$\{\{ !cancelled\(\) && steps\.leg\.outputs\.work == 'true' && inputs\.module-locks \}\}\n\s+uses: AntelopeJS\/\.github\/\.github\/actions\/module-locks-committed@v2\n/,
    );
  });
});
