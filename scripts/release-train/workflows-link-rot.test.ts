import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readText } from "./helpers/read.ts";
import { isObject, type Json, parseJson } from "../ci-metrics/json.ts";
import { root, runStep, workflowText } from "./workflows-helpers.ts";

const text = workflowText("link-rot.yml");
const dead = (url: string, status: string): Json => ({
  url,
  status: { text: status },
});

/** The report the workflow builds from what lychee wrote about the repositories. */
function report(repos: readonly string[], lychee: Json): Json {
  const cwd = mkdtempSync(join(root, "link-rot-"));
  for (const repo of repos)
    mkdirSync(join(cwd, "repos", repo), { recursive: true });
  writeFileSync(join(cwd, "lychee.json"), JSON.stringify(lychee));
  const result = runStep(text, "Build the report", cwd, {
    LYCHEE_EXIT_CODE: "2",
  });
  assert.equal(result.status, 0, result.stderr);
  const built = parseJson(readText(join(cwd, "report/link-rot.json")));
  assert.ok(isObject(built) && built.repos !== undefined);
  return built.repos;
}

test("the link rot run fails when GitHub does not list the repositories", () => {
  const step = "Fetch README.md and docs of the in-scope repositories";
  const heading = `- name: ${step}\n        run: |\n`;
  assert.ok(text.includes(heading));
  const asRunner = text.replace(
    heading,
    `${heading}          set +o pipefail\n`,
  );
  const cwd = mkdtempSync(join(root, "link-rot-"));
  writeFileSync(join(cwd, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const { status } = runStep(asRunner, step, cwd, {
    ORG: "AntelopeJS",
    PATH: `${cwd}:${process.env.PATH}`,
  });
  assert.equal(status, 1);
});

test("the link rot report covers the .github repository", () => {
  assert.deepEqual(report([".github", "one"], { total: 0 }), {
    ".github": {},
    one: {},
  });
});

test("the link rot report lists the links that time out beside the dead ones", () => {
  const file = "repos/one/README.md";
  assert.deepEqual(
    report(["one"], {
      total: 3,
      error_map: { [file]: [dead("https://a.example/", "404 Not Found")] },
      timeout_map: { [file]: [dead("https://b.example/", "Timeout")] },
    }),
    {
      one: {
        "README.md": [
          { url: "https://a.example/", status: "404 Not Found" },
          { url: "https://b.example/", status: "Timeout" },
        ],
      },
    },
  );
});
