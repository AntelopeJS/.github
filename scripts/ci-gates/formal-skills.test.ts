import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { run } from "./gates.mjs";
import { ciCaller, env, repo, root } from "./helpers/repo.ts";

describe("the skills gate on formal-* skills", () => {
  const nothingRuns = (...skills: string[]) =>
    [
      "✖ skills exited 1",
      ...skills.map(
        (skill) =>
          `.agents/skills/${skill}: nothing runs it. Add it to the formal-checks input of ci-node.yml, or, for a test of the normal suite with no check.mjs, name that test file in its SKILL.md.`,
      ),
      "antelopejs-ci: skills failed.",
      "",
    ].join("\n");

  test("fails each formal-* skill that nothing runs", async () => {
    const { cwd } = repo("formal-unrun", {
      ".github/workflows/ci.yml": [
        ciCaller('formal-checks: \'[{"skill": "formal-lease-renewal"}]\''),
        "  other:",
        "    steps:",
        "      # node .agents/skills/formal-commented/check.mjs",
        "      - run: echo # formal-commented",
        "on.paths: [.agents/skills/formal-filtered/**]",
        "",
      ].join("\n"),
      ".github/workflows/filters.yml": [
        "on:",
        "  pull_request:",
        "    paths:",
        "      - .agents/skills/formal-block/check.mjs",
        "",
        "      - .agents/skills/formal-list/check.mjs",
        "  push:",
        "    paths-ignore: [.agents/skills/formal-inline/check.mjs]",
        "",
      ].join("\n"),
      ".agents/skills/formal-block/check.mjs": "",
      ".agents/skills/formal-inline/check.mjs": "",
      ".agents/skills/formal-list/check.mjs": "",
      ".agents/skills/formal-lease/check.mjs": "",
      ".agents/skills/formal-lease/SKILL.md": "Replays `test/lease.test.ts`.\n",
      ".agents/skills/formal-commented/check.mjs": "",
      ".agents/skills/formal-filtered/check.mjs": "",
      ".agents/skills/formal-gone/SKILL.md":
        "Run `test/gone.test.ts` or `dist/test/lease.test.js`.\n",
      ".agents/skills/formal-own/SKILL.md": "Run `own.test.mjs`.\n",
      ".agents/skills/formal-own/own.test.mjs": "",
      "test/lease.test.ts": "",
      "docs/checks.md": "node .agents/skills/formal-lease/check.mjs\n",
    });
    assert.deepEqual(
      await run(["skills"], cwd, env(join(root, "formal-unrun-cache"))),
      {
        code: 1,
        output: nothingRuns(
          "formal-block",
          "formal-commented",
          "formal-filtered",
          "formal-gone",
          "formal-inline",
          "formal-lease",
          "formal-list",
          "formal-own",
        ),
      },
    );
  });

  test("passes a formal-* skill that formal-checks, a hand-written job, a runner or a named test runs", async () => {
    const { cwd } = repo("formal-run", {
      ".github/workflows/ci.yml": [
        ciCaller('formal-checks: \'[{"skill": "formal-input"}]\''),
        "  job:",
        "    steps:",
        "      - run: node .agents/skills/formal-job/check.mjs",
        "  matrix:",
        "    strategy:",
        "      matrix:",
        "        check: [formal-matrix]",
        "",
      ].join("\n"),
      ".github/workflows/formal.yml":
        "on:\n  push:\n    paths:\n      - .agents/skills/formal-both/check.mjs\njobs:\n  both:\n    steps:\n      - run: node .agents/skills/formal-both/check.mjs\n",
      ".agents/skills/formal-both/check.mjs": "",
      ".agents/skills/formal-input/check.mjs": "",
      ".agents/skills/formal-job/check.mjs": "",
      ".agents/skills/formal-matrix/check.mjs": "",
      ".agents/skills/formal-runner/check.mjs": "",
      "checks/formal.ts":
        'export const command = [".agents/skills/formal-runner/check.mjs"];\n',
      ".agents/skills/formal-test/SKILL.md":
        "From `packages/a`, run `node --test tests/paging.test.cjs`.\n",
      "packages/a/tests/paging.test.cjs": "",
    });
    assert.deepEqual(
      await run(["skills"], cwd, env(join(root, "formal-run-cache"))),
      { code: 0, output: "" },
    );
  });
});

describe("the skills gate on a deleted workflow", () => {
  test("reads the workflows left in the checkout when one is deleted and not staged", async () => {
    const { cwd } = repo("deleted-workflow", {
      ".agents/skills/formal-a/SKILL.md": "# A\n",
      ".github/workflows/ci.yml": "jobs: { formal: { name: formal-a } }\n",
      ".github/workflows/old.yml": "jobs: {}\n",
    });
    rmSync(join(cwd, ".github/workflows/old.yml"));
    assert.deepEqual(
      await run(["skills"], cwd, env(join(root, "deleted-workflow-cache"))),
      { code: 0, output: "" },
    );
  });
});
