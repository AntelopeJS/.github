import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import { parseJson } from "./json.ts";
import {
  commitFiles,
  evaluate,
  git,
  hermeticGit,
  interpolate,
  repository,
  root,
  runStep,
} from "./workflows-helpers.ts";
import type { Evaluated } from "./workflows-helpers.ts";
import { ciNode, jobText } from "./workflows-ci-node-legs.ts";

const planStep = "List the packages to rehearse";
const frozenCaller = readText(new URL("./frozen-caller.yml", import.meta.url));
const publicWorkflow =
  "AntelopeJS/.github/.github/workflows/release-npm-public.yml@v2";

function job(id: string, uses: string, entries: string[] = []): string {
  const lines = [
    `  ${id}:`,
    `    uses: ${uses}`,
    "    with:",
    ...entries.map((entry) => `      ${entry}`),
    "    secrets:",
    "      RELEASE_APP_ID: ${{ secrets.RELEASE_APP_ID }}",
  ];
  return `${lines.join("\n")}\n`;
}

const workflow = (...jobs: string[]): string =>
  `name: Release\n\non:\n  workflow_dispatch:\n\npermissions:\n  contents: write\n\njobs:\n${jobs.join("\n")}`;

interface Plan {
  status: number;
  stdout: string;
  packages: unknown;
  summary: string;
}

let plans = 0;

function plan(
  files: Record<string, string>,
  changed: Record<string, string>,
  tier = "fast",
): Plan {
  plans += 1;
  const { directory, sha } = repository(`rehearsal-plan-${plans}`, files);
  commitFiles(directory, "fix: x", changed);
  const summary = join(root, `rehearsal-plan-${plans}.md`);
  const result = runStep(ciNode, planStep, directory, {
    ...hermeticGit,
    TIER: tier,
    BASE: sha,
    GITHUB_STEP_SUMMARY: summary,
  });
  const packages = /^packages=(.*)$/m.exec(result.outputs)?.[1];
  return {
    status: result.status,
    stdout: result.stdout,
    packages: packages === undefined ? undefined : parseJson(packages),
    summary: result.status === 0 ? readText(summary) : "",
  };
}

const single = {
  ".github/workflows/release.yml": frozenCaller,
  "package.json": "{}\n",
};
const root_package = [{ directory: ".", "install-core": false }];

describe("the rehearsal plan of ci-node.yml, on the merge commit", () => {
  test("leaves out a package the default branch gained after the pull request branched, which its head lacks", () => {
    const files = (...names: string[]) => ({
      ".github/workflows/release.yml": workflow(
        ...names.map((name) =>
          job(name, publicWorkflow, [`package-directory: packages/${name}`]),
        ),
      ),
      ...Object.fromEntries(
        names.flatMap((name) => [
          [`packages/${name}/package.json`, "{}\n"],
          [`packages/${name}/.release-it.json`, "{}\n"],
        ]),
      ),
    });
    const { directory } = repository("rehearsal-plan-merge", files("a"));
    git(directory, "branch", "pull-request");
    const base = commitFiles(directory, "feat: b", files("a", "b"));
    git(directory, "checkout", "--quiet", "pull-request");
    commitFiles(directory, "fix: x", { "package.json": "{}\n" });
    git(directory, "checkout", "--quiet", "--detach", base);
    git(directory, "merge", "--quiet", "--no-edit", "pull-request");
    const { status, outputs, stderr } = runStep(ciNode, planStep, directory, {
      ...hermeticGit,
      TIER: "fast",
      BASE: base,
      GITHUB_STEP_SUMMARY: join(root, "rehearsal-plan-merge.md"),
    });
    assert.equal(status, 0, stderr);
    assert.deepEqual(parseJson(/^packages=(.*)$/m.exec(outputs)?.[1] ?? ""), [
      { directory: "packages/a", "install-core": false },
    ]);
  });
});

describe("the rehearsal plan of ci-node.yml, changed files", () => {
  test("plans nothing in the tier none, and nothing for a change to no manifest and no release file", () => {
    const none = plan(single, { "package.json": '{"name":"x"}\n' }, "none");
    assert.deepEqual([none.status, none.packages], [0, []]);
    assert.match(none.summary, /tier `none`/);
    for (const file of [
      "src/x.ts",
      "README.md",
      "src/package.json.ts",
      "docs/my-package.json",
      "packages/x/src/index.ts",
      "packages/interface/x.ts",
      ".github/CODEOWNERS",
      ".github/actions/x/action.yml",
    ]) {
      const quiet = plan(single, { [file]: "x\n" });
      assert.deepEqual([quiet.status, quiet.packages], [0, []], file);
      assert.match(quiet.summary, /no manifest or release file changed/, file);
    }
  });

  test("plans every package the release callers name when a manifest or a release file changed", () => {
    const files = [
      "package.json",
      "packages/x/package.json",
      ".release-it.json",
      "packages/x/.release-it.json",
      "pnpm-lock.yaml",
      "packages/x/pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      ".npmrc",
      "changelogen.config.json",
      ".github/workflows/ci.yml",
      "packages/interface-x/src/index.ts",
    ];
    for (const file of files) {
      for (const tier of ["fast", "full"]) {
        const noisy = plan(single, { [file]: "x\n" }, tier);
        assert.deepEqual(
          [noisy.status, noisy.packages],
          [0, root_package],
          `${file} in ${tier}`,
        );
        assert.match(
          noisy.summary,
          new RegExp(`\`\\.\` .*\`${file.replaceAll(".", "\\.")}\` changed`),
          file,
        );
      }
    }
  });
});

describe("the rehearsal plan of ci-node.yml, packages and skips", () => {
  test("lists each package of a multi-package caller once, with whether it installs the CLI, and only those whose caller publishes to the public registry", () => {
    const release = (id: string, entries: string[]) =>
      job(id, publicWorkflow, entries);
    const caller = workflow(
      release("release-a", [
        "package-directory: packages/a",
        "install-core: true",
      ]),
      release("release-a-again", ["package-directory: packages/a"]),
      `  release-inline:\n    uses: ${publicWorkflow}\n    with: { package-directory: "packages/d", install-core: true } # one line\n    secrets: inherit\n`,
      release("release-b", [
        'package-directory: "packages/b/"  # the second package',
      ]),
      job(
        "release-private",
        "AntelopeJS/.github/.github/workflows/release-npm-private.yml@v2",
        ["package-directory: packages/private"],
      ),
      job(
        "release-direct",
        "AntelopeJS/.github/.github/workflows/release-npm.yml@v2",
        [
          "registry: public",
          "package-directory: ./packages/c",
          "install-core: false",
        ],
      ),
      job(
        "release-direct-private",
        "AntelopeJS/.github/.github/workflows/release-npm.yml@v2",
        ["registry: private", "package-directory: packages/direct-private"],
      ),
      job(
        "elsewhere",
        "AntelopeJS/another/.github/workflows/release-npm-public.yml@v2",
        ["package-directory: packages/elsewhere"],
      ),
      job("local", "./.github/workflows/release-npm-public.yml", [
        "package-directory: packages/local",
      ]),
    );
    const manifests = Object.fromEntries(
      ["a", "b", "c", "d", "private"].map((name) => [
        `packages/${name}/.release-it.json`,
        "{}\n",
      ]),
    );
    const result = plan(
      {
        ".github/workflows/release.yaml": caller,
        "package.json": "{}\n",
        ...manifests,
      },
      { "packages/a/package.json": "{}\n" },
    );
    assert.deepEqual(
      [result.status, result.packages],
      [
        0,
        [
          { directory: "packages/a", "install-core": true },
          { directory: "packages/b", "install-core": false },
          { directory: "packages/c", "install-core": false },
          { directory: "packages/d", "install-core": true },
        ],
      ],
      result.stdout,
    );
    assert.match(result.summary, /`packages\/a`, `packages\/b`, `packages\/c`/);
  });

  test("skips a package directory that an expression gives, with a warning, since only its run knows it", () => {
    const caller = workflow(
      job("release", publicWorkflow, [
        "package-directory: ${{ inputs.package }}",
      ]),
      job("other", publicWorkflow, ["package-directory: packages/a"]),
    );
    const result = plan(
      {
        ".github/workflows/release.yml": caller,
        "packages/a/.release-it.json": "{}\n",
      },
      { "package.json": "{}\n" },
    );
    assert.deepEqual(
      [result.status, result.packages],
      [0, [{ directory: "packages/a", "install-core": false }]],
    );
    assert.match(
      result.stdout,
      /^::warning file=\.github\/workflows\/release\.yml::release passes package-directory as an expression/m,
    );
  });
});

describe("the rehearsal plan of ci-node.yml, refusals", () => {
  test("fails for a package of a workspace that has no .release-it.json, which the release train would never release", () => {
    const caller = workflow(
      job("release-a", publicWorkflow, ["package-directory: packages/a"]),
      job("release-b", publicWorkflow, ["package-directory: packages/b"]),
    );
    const result = plan(
      {
        ".github/workflows/release.yml": caller,
        "packages/a/.release-it.json": "{}\n",
      },
      { "packages/a/package.json": "{}\n" },
    );
    assert.equal(result.status, 1);
    assert.match(
      result.stdout,
      /^::error::packages\/b is released by a caller but has no tracked \.release-it\.json/m,
    );
    assert.doesNotMatch(result.stdout, /packages\/a is released/);
    const untouched = plan(
      {
        ".github/workflows/release.yml": caller,
        "packages/a/.release-it.json": "{}\n",
      },
      { "src/x.ts": "x\n" },
    );
    assert.deepEqual(
      [untouched.status, untouched.packages],
      [0, []],
      "a pull request that touches no release file fails on nothing",
    );
  });

  test("plans nothing when no caller releases to the public registry, and says so", () => {
    const caller = workflow(
      job(
        "release",
        "AntelopeJS/.github/.github/workflows/release-npm-private.yml@v2",
        ["package-directory: packages/a"],
      ),
    );
    const result = plan(
      {
        ".github/workflows/release.yml": caller,
        "packages/a/.release-it.json": "{}\n",
      },
      { "package.json": "{}\n" },
    );
    assert.deepEqual([result.status, result.packages], [0, []]);
    assert.match(
      result.summary,
      /no caller of a public release workflow names a package/,
    );
  });
});

describe("the rehearsal jobs of ci-node.yml", () => {
  const key = (id: string, name: string): string =>
    new RegExp(`^ {4}${name}: (.*)$`, "m").exec(jobText(id))?.[1] ?? "";
  const withOf = (id: string): Record<string, string> => {
    const section = jobText(id).split("\n    with:\n")[1] ?? "";
    return Object.fromEntries(
      [...section.matchAll(/^ {6}([\w-]+): (.+)$/gm)].map(
        ([, name = "", value = ""]) => [name, value],
      ),
    );
  };

  test("the plan runs on pull requests only, reads the repository, and has a constant name", () => {
    assert.equal(key("rehearsal-plan", "name"), "Release rehearsal plan");
    assert.equal(
      key("rehearsal-plan", "if"),
      "github.event_name == 'pull_request'",
    );
    assert.equal(key("rehearsal-plan", "timeout-minutes"), "5");
    assert.match(
      jobText("rehearsal-plan"),
      /^ {4}permissions:\n {6}contents: read\n/m,
    );
    assert.equal(key("rehearsal-plan", "runs-on"), key("e2e-suite", "runs-on"));
    assert.match(
      jobText("rehearsal-plan"),
      /^ {6}packages: \$\{\{ steps\.plan\.outputs\.packages \}\}$/m,
    );
  });

  test("the rehearsal calls release-npm.yml in rehearsal mode once per planned package, and only for a plan that holds one", () => {
    const text = jobText("rehearsal");
    assert.equal(key("rehearsal", "name"), "Release rehearsal");
    assert.equal(
      key("rehearsal", "uses"),
      "AntelopeJS/.github/.github/workflows/release-npm.yml@v2",
    );
    assert.equal(key("rehearsal", "needs"), "[rehearsal-plan]");
    assert.match(text, /^ {4}permissions:\n {6}contents: read\n/m);
    assert.match(
      text,
      /^ {4}strategy:\n {6}fail-fast: false\n {6}matrix:\n {8}include: \$\{\{ fromJSON\(needs\.rehearsal-plan\.outputs\.packages\) \}\}\n/m,
    );
    const run = (packages: string): Evaluated =>
      evaluate(key("rehearsal", "if"), {
        needs: { "rehearsal-plan": { outputs: { packages } } },
      });
    assert.deepEqual(
      [run(""), run("[]"), run('[{"directory":".","install-core":false}]')],
      [false, false, true],
    );
    const matrix = { directory: "packages/a", "install-core": true };
    const inputs = withOf("rehearsal");
    assert.deepEqual(Object.keys(inputs), [
      "registry",
      "package-directory",
      "install-core",
      "rehearsal",
      "rehearsal-commands",
    ]);
    assert.deepEqual(
      [
        inputs.registry,
        inputs.rehearsal,
        interpolate(inputs["package-directory"] ?? "", { matrix }),
        evaluate(inputs["install-core"] ?? "", { matrix }),
      ],
      ["public", "true", "packages/a", true],
    );
  });
});
