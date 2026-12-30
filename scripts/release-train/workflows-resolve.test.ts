import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { write } from "../ci-gates/helpers/git.ts";
import { resolveVersion } from "./helpers/release-npm.ts";
import {
  checkout,
  commitFiles,
  firstCommit,
  git,
  head,
  packageCommit,
  packagePath,
  previewSuffix,
  root,
  runStep,
  stepOf,
  text,
} from "./workflows-helpers.ts";

describe("release-npm.yml resolve release version, previews", () => {
  test("Resolve release version derives the preview from npm latest and skips what needs no publish", () => {
    const version = (env: Record<string, string>) =>
      resolveVersion(packagePath, {
        MODE: "preview",
        GITHUB_SHA: head,
        ...env,
      });
    assert.equal(
      version({ FAKE_LATEST: "0.4.2" }).outputs,
      `version=0.4.3-${previewSuffix}\n`,
    );
    assert.equal(
      version({ FAKE_NEXT_HEAD: "0".repeat(40), FAKE_LATEST: "1.8.6" }).outputs,
      `version=1.8.7-${previewSuffix}\n`,
    );
    assert.equal(
      version({ FAKE_NEXT_HEAD: firstCommit, FAKE_LATEST: "0.4.2" }).outputs,
      `version=0.4.3-${previewSuffix}\n`,
    );
    assert.equal(version({}).outputs, `version=0.4.2-${previewSuffix}\n`);
    const unchanged = version({
      FAKE_NEXT_HEAD: packageCommit,
      FAKE_LATEST: "0.4.2",
    });
    assert.deepEqual([unchanged.status, unchanged.outputs], [0, ""]);
    const published = version({
      FAKE_LATEST: "0.4.2",
      FAKE_PUBLISHED: `0.4.3-${previewSuffix}`,
    });
    assert.deepEqual([published.status, published.outputs], [0, ""]);
  });

  test("Resolve release version derives a pull request preview from the head commit, and skips one npm already holds", () => {
    const mergeCommit = "f".repeat(40);
    const version = (env: Record<string, string>) =>
      resolveVersion(packagePath, {
        MODE: "pull-request",
        PULL_REQUEST: "12",
        GITHUB_SHA: mergeCommit,
        ...env,
      });
    const suffix = `pr.12.3.g${head.slice(0, 7)}`;
    assert.equal(version({}).outputs, `version=0.0.0-${suffix}\n`);
    const published = version({
      FAKE_LATEST: "0.4.2",
      FAKE_PUBLISHED: `0.0.0-${suffix}`,
    });
    assert.deepEqual(
      [published.status, published.outputs, published.stdout],
      [
        0,
        "",
        `::notice::@antelopejs/x@0.0.0-${suffix} is already published.\n`,
      ],
    );
  });
});

describe("release-npm.yml resolve release version, stable versions", () => {
  test("Resolve release version publishes no preview when only the version and the changelog changed", () => {
    const repository = join(root, `release-version-changelog`);
    const directory = join(repository, "packages", "x");
    mkdirSync(directory, { recursive: true });
    git(repository, "init", "--quiet");
    const step = (files: Record<string, string>): string => {
      write(directory, files);
      git(repository, "add", "--all");
      git(repository, "commit", "--quiet", "-m", "x");
      return git(repository, "rev-parse", "HEAD");
    };
    const manifest = (version: string, range = ">=1.8.6 <1.9.0") =>
      `${JSON.stringify({ name: "@antelopejs/x", version, dependencies: { "@antelopejs/mongodb": range } }, null, 2)}\n`;
    const preview = step({
      "package.json": manifest("0.4.2"),
      "index.js": "x\n",
    });
    const release = step({
      "package.json": manifest("0.4.3"),
      "CHANGELOG.md": "# Changelog\n\n## v0.4.3\n",
    });
    const range = step({ "package.json": manifest("0.4.4", ">=1.8.7 <1.9.0") });
    const source = step({ "index.js": "y\n" });
    const custom = step({
      "changelogen.config.json": '{ "output": "./HISTORY.md" }\n',
    });
    const customRelease = step({
      "package.json": manifest("0.4.5", ">=1.8.7 <1.9.0"),
      "HISTORY.md": "## v0.4.5\n",
    });
    const resolve = (previous: string, sha: string) => {
      git(repository, "checkout", "--quiet", "--detach", sha);
      return resolveVersion(directory, {
        MODE: "preview",
        GITHUB_SHA: sha,
        FAKE_NEXT_HEAD: previous,
        FAKE_LATEST: "0.4.3",
      });
    };
    const skipped = resolve(preview, release);
    assert.deepEqual(
      [skipped.status, skipped.outputs],
      [0, ""],
      skipped.stderr,
    );
    assert.equal(
      skipped.stdout,
      "::notice::@antelopejs/x ships nothing new since its last preview, so it gets no new one.\n",
    );
    assert.match(
      resolve(release, range).outputs,
      /^version=0\.4\.4-next\.\d+\.g[0-9a-f]{7}\n$/,
    );
    assert.match(resolve(range, source).outputs, /^version=0\.4\.4-next\./);
    assert.equal(resolve(custom, customRelease).outputs, "");
    assert.match(
      resolve(source, customRelease).outputs,
      /^version=0\.4\.4-next\./,
    );
  });

  test("Resolve release version refuses a stable version that changes the major or does not move forward", () => {
    const stable = (release: string, latest: string, publishedFrom = "") =>
      resolveVersion(packagePath, {
        MODE: "stable",
        RELEASE_VERSION: release,
        FAKE_LATEST: latest,
        FAKE_STABLE_HEAD: publishedFrom,
        GITHUB_REF_NAME: "main",
      });
    assert.equal(stable("0.5.0", "0.4.2").outputs, "version=0.5.0\n");
    assert.equal(stable("0.4.3", "0.4.2").outputs, "version=0.4.3\n");
    assert.equal(stable("0.1.0", "").outputs, "version=0.1.0\n");
    assert.equal(stable("1.0.0", "0.4.2").status, 1);
    assert.equal(stable("0.4.1", "0.4.2").status, 1);
    assert.equal(stable("0.3.9", "0.4.2").status, 1);
  });
});

describe("release-npm.yml", () => {
  test("Resolve release version resumes a stable version npm holds without its tag, and refuses one it cannot finish", () => {
    const stable = (publishedFrom: string) =>
      resolveVersion(packagePath, {
        MODE: "stable",
        RELEASE_VERSION: "0.4.2",
        FAKE_LATEST: "0.4.2",
        FAKE_STABLE_HEAD: publishedFrom,
        GITHUB_REF_NAME: "main",
      });
    assert.equal(stable(head).outputs, "resume=true\nversion=0.4.2\n");
    const refused = (from: string, shown = from) => {
      const result = stable(from);
      assert.deepEqual(
        [result.status, result.stderr],
        [
          1,
          `npm holds @antelopejs/x 0.4.2 from commit ${shown}, not from main at the planned commit ${head}, so this run cannot finish its release.\n`,
        ],
      );
    };
    refused(firstCommit);
    refused("1".repeat(40));
    refused("", "unknown");
    git(checkout, "tag", "v0.4.2");
    const released = stable("");
    git(checkout, "tag", "--delete", "v0.4.2");
    assert.deepEqual(
      [released.status, released.stderr],
      [
        1,
        "@antelopejs/x 0.4.2 is released: npm holds it and the tag v0.4.2 exists.\n",
      ],
    );
  });

  test("Resolve release version publishes no preview for a separately released nested package", () => {
    const previews = join(root, `release-previews`);
    mkdirSync(previews);
    git(previews, "init", "--quiet");
    const manifest = (version: string, dependencies = {}) =>
      `${JSON.stringify({ name: "@antelopejs/x", version, dependencies }, null, 2)}\n`;
    const previous = commitFiles(previews, "feat: x", {
      "package.json": manifest("0.5.0"),
      "src/index.js": "x\n",
      "inner/package.json": "{}\n",
      "inner/.release-it.json": "{}\n",
      "frontend-vue/package.json": "{}\n",
      "pnpm-lock.yaml": "inner: 0.1.0\n",
    });
    const decide = (from: string, to: string) =>
      resolveVersion(previews, {
        MODE: "preview",
        GITHUB_SHA: to,
        FAKE_NEXT_HEAD: from,
        FAKE_LATEST: "0.5.0",
      }).outputs;
    const nested = commitFiles(previews, "chore(release): inner v0.2.0", {
      "inner/CHANGELOG.md": "## v0.2.0\n",
      "inner/index.js": "y\n",
      "pnpm-lock.yaml": "inner: 0.2.0\n",
    });
    assert.equal(decide(previous, nested), "");
    const frontend = commitFiles(previews, "fix(frontend): x", {
      "frontend-vue/index.vue": "x\n",
    });
    assert.match(decide(previous, frontend), /^version=0\.5\.1-next\./);
  });

  test("Resolve release version publishes a preview for a change to an outside file packedFrom names, and none for a file beside it", () => {
    const repo = join(root, `release-previews-packed-from`);
    mkdirSync(repo);
    git(repo, "init", "--quiet");
    const previous = commitFiles(repo, "feat: x", {
      "packages/x/package.json": `${JSON.stringify({ name: "@antelopejs/x", version: "0.5.0", packedFrom: ["../../scripts/sync.mjs"] })}\n`,
    });
    const decide = (to: string) =>
      resolveVersion(join(repo, "packages/x"), {
        MODE: "preview",
        GITHUB_SHA: to,
        FAKE_NEXT_HEAD: previous,
        FAKE_LATEST: "0.5.0",
      }).outputs;
    const beside = commitFiles(repo, "fix(resolve): x", {
      "scripts/resolve.mjs": "\n",
    });
    assert.equal(decide(beside), "");
    const packed = commitFiles(repo, "fix(sync): x", {
      "scripts/sync.mjs": "\n",
    });
    assert.match(decide(packed), /^version=0\.5\.1-next\./);
  });
});

describe("release-npm.yml", () => {
  test("Resolve pnpm workspace root picks the outermost workspace whose packages globs include the package, and the nearest one when none does, and keys the store on its lockfile, which ci-node.yml saves it under", () => {
    const standalone = 'packages:\n  - "."\nminimumReleaseAge: 1440\n';
    const members =
      "packages:\n  - packages/*\n  - packages/*/frontend-vue\n\nminimumReleaseAge: 1440\n";
    const repositories = {
      mailing: {
        "pnpm-workspace.yaml": members,
        "pnpm-lock.yaml": "",
        "packages/dms-mailing/package.json": "{}\n",
        "packages/dms-mailing/pnpm-lock.yaml": "",
        "packages/dms-mailing/pnpm-workspace.yaml": standalone,
        "packages/dms-mailing/frontend-vue/pnpm-workspace.yaml":
          "packages:\n  - '.'\n",
        "e2e/playground-deps/package.json": "{}\n",
        "e2e/playground-deps/pnpm-workspace.yaml": standalone,
      },
      automation: {
        "pnpm-lock.yaml": "",
        "pnpm-workspace.yaml":
          "packages:\n  - 'packages/*'\n  - \"!packages/legacy\"\n  - ./packages/*/frontend-vue/\n",
        "packages/dms-automation/package.json": "{}\n",
        "packages/dms-automation/pnpm-workspace.yaml": standalone,
        "packages/dms-automation/frontend-vue/package.json": "{}\n",
        "packages/dms-automation/frontend-vue/pnpm-workspace.yaml": standalone,
        "packages/legacy/package.json": "{}\n",
        "packages/legacy/pnpm-workspace.yaml": standalone,
      },
      single: {
        "package.json": "{}\n",
        "pnpm-lock.yaml": "",
        "pnpm-workspace.yaml": standalone,
        "frontend-vue/package.json": "{}\n",
        "frontend-vue/pnpm-workspace.yaml": standalone,
      },
      unshared: {
        "pnpm-workspace.yaml": members,
        "packages/x/package.json": "{}\n",
        "packages/x/pnpm-lock.yaml": "",
      },
      bare: { "packages/x/package.json": "{}\n", "pnpm-lock.yaml": "" },
      nolock: { "packages/x/package.json": "{}\n" },
    } satisfies Record<string, Record<string, string>>;
    for (const [name, files] of Object.entries(repositories))
      write(join(root, `workspace-${name}`), files);
    const resolved = (name: string, directory: string): string => {
      const result = runStep(
        text,
        "Resolve pnpm workspace root",
        join(root, `workspace-${name}`),
        { PACKAGE_DIRECTORY: directory },
      );
      assert.equal(result.status, 0, result.stderr);
      return result.outputs;
    };
    const cases: [string, string, string, string?][] = [
      ["mailing", "packages/dms-mailing", ".", "pnpm-lock.yaml"],
      ["mailing", "./packages/dms-mailing/", ".", "pnpm-lock.yaml"],
      [
        "mailing",
        "e2e/playground-deps",
        "e2e/playground-deps",
        "pnpm-lock.yaml",
      ],
      ["automation", "packages/dms-automation", ".", "pnpm-lock.yaml"],
      [
        "automation",
        "packages/dms-automation/frontend-vue",
        ".",
        "pnpm-lock.yaml",
      ],
      ["automation", "packages/legacy", "packages/legacy", "pnpm-lock.yaml"],
      ["single", ".", ".", "pnpm-lock.yaml"],
      ["unshared", "packages/x", ".", "packages/x/pnpm-lock.yaml"],
      ["bare", "packages/x", "packages/x", "pnpm-lock.yaml"],
    ];
    assert.deepEqual(
      cases.map(([name, directory]) => [
        name,
        directory,
        resolved(name, directory),
      ]),
      cases.map(([name, directory, expected, lockfile = "pnpm-lock.yaml"]) => [
        name,
        directory,
        `install-directory=${expected}\nlockfile=${lockfile}\n`,
      ]),
    );
    const missing = runStep(
      text,
      "Resolve pnpm workspace root",
      join(root, "workspace-nolock"),
      { PACKAGE_DIRECTORY: "packages/x" },
    );
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /No pnpm-lock\.yaml found/);
    assert.match(
      stepOf(text, "Restore the pnpm store"),
      /^ {10}cache-dependency-path: \$\{\{ steps\.workspace\.outputs\.lockfile \}\}$/m,
    );
  });
});
