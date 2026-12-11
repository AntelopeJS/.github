import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import {
  repoFile,
  root,
  runStep,
  type StepResult,
} from "./helpers/workflow.ts";

const refresh = repoFile(".github/workflows/module-locks-refresh.yml");
const SKIP =
  "Skip the run while a Renovate AntelopeJS packages pull request is open";
const GUARDED = [
  "Check the refresh patch",
  "Push the refreshed locks",
  "Open, update or close the pull request, and turn on its auto-merge",
];

const skip = (open: object[]): StepResult =>
  runStep(refresh, SKIP, root, {
    GITHUB_REPOSITORY: "AntelopeJS/api",
    BASE: "main",
    GH_TOKEN: "unused",
    GH_OPEN: JSON.stringify(open),
  });

describe("module-locks-refresh.yml with a Renovate AntelopeJS packages pull request", () => {
  test("skips the run with a notice while one is open", () => {
    const result = skip([
      { number: 3, headRefName: "other", isCrossRepository: false },
      {
        number: 9,
        headRefName: "renovate/antelopejs-packages",
        isCrossRepository: false,
      },
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.outputs.skip, "true");
    assert.match(
      result.stdout,
      /::notice::Skipped: the Renovate AntelopeJS packages pull request #9 is open on main/,
    );
    assert.match(
      readText(join(result.temp, "summary")),
      /Skipped: the Renovate AntelopeJS packages pull request #9/,
    );
  });

  test("runs as before without one, and ignores a fork's", () => {
    for (const open of [
      [],
      [{ number: 3, headRefName: "renovate/other", isCrossRepository: false }],
      [
        {
          number: 4,
          headRefName: "renovate/antelopejs-packages",
          isCrossRepository: true,
        },
      ],
    ]) {
      const result = skip(open);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.outputs.skip, "false");
      assert.doesNotMatch(result.stdout, /::notice::/);
    }
  });

  test("pushes nothing and opens or updates no pull request while the skip is on", () => {
    const publish = refresh.slice(refresh.indexOf("  publish:"));
    for (const name of GUARDED) {
      const start = publish.indexOf(`- name: ${name}`);
      assert.notEqual(start, -1, name);
      assert.match(
        publish.slice(start, start + 200),
        /if: steps\.renovate\.outputs\.skip != 'true'/,
        name,
      );
    }
  });
});
