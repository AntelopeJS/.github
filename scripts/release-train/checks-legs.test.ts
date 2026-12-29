import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { workflowText } from "./workflows-helpers.ts";

test("a leg of Checks lints every workflow, the ones no caller runs included", () => {
  assert.match(
    workflowText("release-train-checks.yml"),
    /^ *"\$RUNNER_TEMP\/actionlint" \.github\/workflows\/\*\.yml$/m,
  );
  assert.match(
    workflowText("release-train-checks.yml"),
    /^ *run: pnpm run checks$/m,
  );
});

test("the legs whose scripts run on callers' Node 24 typecheck against @types/node 24", () => {
  for (const folder of ["ci-gates", "interface-consumers", "module-locks"]) {
    const leg = workflowText(`${folder}-checks.yml`);
    assert.match(leg, /@types\/node@24\./, folder);
    assert.match(
      leg,
      new RegExp(`tsc" -p scripts/${folder}/tsconfig\\.json`),
      folder,
    );
  }
});

test("every scripts folder that holds a suite has a leg of Checks that runs it", () => {
  const files = globSync("*/*.test.ts", {
    cwd: new URL("../", import.meta.url),
  });
  const folders = new Set(files.map((file) => dirname(file)));
  assert.ok(folders.has("release-train"));
  for (const folder of folders) {
    const leg = `${folder}-checks.yml`;
    assert.match(
      workflowText("checks.yml"),
      new RegExp(`^    uses: \\./\\.github/workflows/${leg}$`, "m"),
      `checks.yml calls ${leg}`,
    );
    assert.match(
      workflowText(leg),
      new RegExp(`node --test .*'scripts/${folder}/\\*\\.test\\.ts'`),
      `${leg} runs the suite of ${folder}`,
    );
  }
});

test("every action a workflow pins to a commit names its version, without which Renovate skips the pin", () => {
  const files = globSync("*.yml", {
    cwd: new URL("../../.github/workflows/", import.meta.url),
  });
  assert.ok(files.includes("release-npm.yml"));
  assert.deepEqual(
    files.flatMap((file) =>
      [
        ...workflowText(file).matchAll(/uses: \S+@[0-9a-f]{40}(?! # v\d).*$/gm),
      ].map(([line]) => `${file}: ${line}`),
    ),
    [],
  );
});
