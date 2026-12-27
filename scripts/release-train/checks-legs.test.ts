import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { workflowText } from "./workflows-helpers.ts";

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
