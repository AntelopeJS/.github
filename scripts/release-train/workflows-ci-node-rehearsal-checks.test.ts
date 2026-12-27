import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import type { Json, JsonObject } from "./json.ts";
import {
  commitFiles,
  git,
  hermeticGit,
  interpolate,
  repository,
  root,
} from "./workflows-helpers.ts";
import { jobText } from "./workflows-ci-node-legs.ts";

const everyCheck = "run checks, skipping test";
const lightChecks = "run checks, skipping test,lint,typecheck";

const block =
  /^ {6}rehearsal-commands: \|\n((?: {8}.*\n|\n)+)/m
    .exec(jobText("rehearsal"))?.[1]
    ?.replace(/^ {8}/gm, "") ?? "";

const bin = join(root, "rehearsal-checks-bin");
mkdirSync(bin);
writeFileSync(
  join(bin, "pnpm"),
  [
    "#!/bin/sh",
    'echo "$*${ANTELOPEJS_CHECKS_SKIP:+, skipping $ANTELOPEJS_CHECKS_SKIP}" >> "$PNPM_LOG"',
    'if [ "$*" = "run checks" ] && [ "$ANTELOPEJS_CHECKS_SKIP" = "$FAILING_SKIP" ]; then exit 1; fi',
    "",
  ].join("\n"),
);
chmodSync(join(bin, "pnpm"), 0o755);

interface Options {
  base?: string;
  failing?: string;
  setup?: string;
}

interface Checks {
  status: number | null;
  ran: string[];
  summary: string;
}

const manifest = {
  name: "@antelopejs/x",
  version: "0.4.2",
  scripts: { build: "tsc" },
  exports: { ".": { types: "./x.d.ts", default: "./x.js" } },
  dependencies: { y: "~1.0.0" },
};
const packageJson = (changes: JsonObject = {}): string =>
  `${JSON.stringify({ ...manifest, ...changes }, null, 2)}\n`;
const blocksJson = (dmsVersion: Json, type = "Spacer"): string =>
  `${JSON.stringify({ schemaVersion: 1, dmsVersion, blocks: [{ type }] }, null, 2)}\n`;
const files = {
  "package.json": packageJson({ name: "workspace" }),
  "packages/x/package.json": packageJson(),
  "packages/x/README.md": "# x\n",
  "packages/x/x.ts": "export {};\n",
  "packages/x/data.json": '{ "version": "0.4.2" }\n',
  "packages/x/docs-data/blocks.json": blocksJson("0.4.2"),
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
};
const release = {
  "packages/x/package.json": packageJson({ version: "0.4.3" }),
  "packages/x/CHANGELOG.md": "## 0.4.3\n",
  "packages/x/README.md": "# x 0.4.3\n",
};

let releases = 0;

function checksAfter(
  change: (directory: string) => void,
  options: Options = {},
): Checks {
  releases += 1;
  const name = `rehearsal-checks-${releases}`;
  const { directory, sha } = repository(name, files);
  change(directory);
  const { base = sha, failing = "none", setup = "" } = options;
  const log = join(root, `${name}.log`);
  const summary = join(root, `${name}.md`);
  writeFileSync(summary, "");
  const commands = interpolate(block, {
    github: { event: { pull_request: { head: { sha: base } } } },
    inputs: { "setup-commands": setup },
  });
  const result = spawnSync("bash", ["-euo", "pipefail", "-c", commands], {
    cwd: directory,
    encoding: "utf8",
    env: {
      ...process.env,
      ...hermeticGit,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      PNPM_LOG: log,
      FAILING_SKIP: failing,
      GITHUB_STEP_SUMMARY: summary,
    },
  });
  return {
    status: result.status,
    ran: readText(log).trimEnd().split("\n"),
    summary: readText(summary),
  };
}

const commit =
  (changed: Record<string, string>) =>
  (directory: string): void => {
    commitFiles(directory, "chore(release): v0.4.3", {
      ...release,
      ...changed,
    });
  };

const manifestChange = (changes: JsonObject) =>
  commit({
    "packages/x/package.json": packageJson({ version: "0.4.3", ...changes }),
  });
const beyond = (path: string): string =>
  `the release commit changed "${path}" beyond Markdown and version fields`;
const unreadable = "the release commit could not be read";
const everything: [string, (directory: string) => void, string, Options?][] = [
  [
    "a changed dependency",
    manifestChange({ dependencies: { y: "~1.1.0" } }),
    beyond("packages/x/package.json"),
  ],
  [
    "a changed script",
    manifestChange({ scripts: { build: "tsc -b" } }),
    beyond("packages/x/package.json"),
  ],
  [
    "another order of the export conditions, which picks the types",
    manifestChange({
      exports: { ".": { default: "./x.js", types: "./x.d.ts" } },
    }),
    beyond("packages/x/package.json"),
  ],
  [
    "a changed lockfile",
    commit({ "pnpm-lock.yaml": "lockfileVersion: '9.1'\n" }),
    beyond("pnpm-lock.yaml"),
  ],
  [
    "a new version in another JSON file",
    commit({ "packages/x/data.json": '{ "version": "0.4.3" }\n' }),
    beyond("packages/x/data.json"),
  ],
  [
    "another block in the catalogue",
    commit({
      "packages/x/docs-data/blocks.json": blocksJson("0.4.3", "Divider"),
    }),
    beyond("packages/x/docs-data/blocks.json"),
  ],
  [
    "a dmsVersion that is no longer text, which changes its type",
    commit({ "packages/x/docs-data/blocks.json": blocksJson(4) }),
    unreadable,
  ],
  [
    "a changed source file",
    commit({ "packages/x/x.ts": 'export const version = "0.4.3";\n' }),
    beyond("packages/x/x.ts"),
  ],
  [
    "a new package.json",
    commit({ "packages/z/package.json": packageJson() }),
    beyond("packages/z/package.json"),
  ],
  [
    "a source file renamed to Markdown",
    (directory) => {
      git(directory, "mv", "packages/x/x.ts", "packages/x/x.md");
      commit({})(directory);
    },
    beyond("packages/x/x.ts"),
  ],
  [
    "a renamed Markdown file",
    (directory) => {
      git(directory, "mv", "packages/x/README.md", "packages/x/GUIDE.md");
      git(directory, "commit", "--quiet", "-m", "chore(release): v0.4.3");
    },
    beyond("packages/x/README.md"),
  ],
  [
    "a Markdown file turned into a symlink",
    (directory) => {
      rmSync(join(directory, "packages/x/README.md"));
      symlinkSync("x.ts", join(directory, "packages/x/README.md"));
      git(directory, "commit", "--quiet", "--all", "-m", "chore: v0.4.3");
    },
    beyond("packages/x/README.md"),
  ],
  [
    "a source file changed in a commit before the last one",
    (directory) => {
      commitFiles(directory, "chore: hook", { "packages/x/x.ts": "\n" });
      commit({})(directory);
    },
    beyond("packages/x/x.ts"),
  ],
  [
    "a file left uncommitted",
    (directory) => {
      commit({})(directory);
      writeFileSync(join(directory, "packages/x/generated.ts"), "\n");
    },
    "the release left uncommitted files",
  ],
  ["no commit", () => {}, "the release committed no change"],
  [
    "a package.json that is not JSON",
    commit({ "packages/x/package.json": "{\n" }),
    unreadable,
  ],
  [
    "an unreadable diff, whose base is not in the checkout",
    commit({}),
    unreadable,
    { base: "0123456789012345678901234567890123456789" },
  ],
];

describe("the checks of a release rehearsal", () => {
  test("a release commit of Markdown, package.json versions and the dmsVersion of a block catalogue skips lint and typecheck, and still runs the other checks after the install and the setup commands", () => {
    const checks = checksAfter(
      commit({
        "package.json": packageJson({ name: "workspace", version: "0.4.3" }),
        "packages/x/docs-data/blocks.json": blocksJson("0.4.3"),
      }),
      { setup: "pnpm run build\npnpm run codegen" },
    );
    assert.deepEqual(checks, {
      status: 0,
      ran: [
        "install --frozen-lockfile",
        "run build",
        "run codegen",
        lightChecks,
      ],
      summary:
        "Release rehearsal checks: all but `test`, `lint` and `typecheck`, since the release commit changed only Markdown and version fields.\n",
    });
  });

  test("setup commands that change folder and exit still leave the checks to run at the root", () => {
    const { status, ran } = checksAfter(commit({}), {
      setup: 'cd packages\nPNPM_LOG="$PNPM_LOG" pnpm run build\nexit 0',
    });
    assert.deepEqual(
      [status, ran],
      [0, ["install --frozen-lockfile", "run build", lightChecks]],
    );
  });

  test("setup commands that fail fail the rehearsal", () => {
    const { status, ran } = checksAfter(commit({}), {
      setup: "false\npnpm run build",
    });
    assert.deepEqual([status, ran], [1, ["install --frozen-lockfile"]]);
  });

  for (const [change, apply, reason, options] of everything)
    test(`lint and typecheck run after a release with ${change}`, () => {
      assert.deepEqual(checksAfter(apply, options), {
        status: 0,
        ran: ["install --frozen-lockfile", everyCheck],
        summary: `Release rehearsal checks: all but \`test\`, since ${reason}.\n`,
      });
    });

  test("checks that fail without lint and typecheck, as a script that refuses these names does, run again with them, and that run decides", () => {
    const refusing = checksAfter(commit({}), {
      failing: "test,lint,typecheck",
    });
    assert.deepEqual(refusing, {
      status: 0,
      ran: ["install --frozen-lockfile", lightChecks, everyCheck],
      summary:
        "Release rehearsal checks: all but `test`, since the checks failed without `lint` and `typecheck`.\n",
    });
  });

  test("checks that fail with lint and typecheck fail the rehearsal", () => {
    const failed = checksAfter(
      commit({ "packages/x/x.ts": "export const x = 1;\n" }),
      { failing: "test" },
    );
    assert.deepEqual([failed.status, failed.ran.at(-1)], [1, everyCheck]);
  });
});
