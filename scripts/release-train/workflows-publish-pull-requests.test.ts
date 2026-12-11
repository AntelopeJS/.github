import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import { parseObject } from "./json.ts";
import {
  fakeNpm,
  hermeticGit,
  repository,
  root,
  runStep,
  text,
} from "./workflows-helpers.ts";
import { publishPreview } from "./helpers/publish-preview.ts";

describe("release-npm.yml pull request previews", () => {
  test("a private pull request preview publishes the pull request version under pr-<number>, recording the head commit as gitHead", () => {
    const { directory, sha } = repository(`release-pull-request`, {
      "package.json": JSON.stringify({
        name: "@antelopejs/x",
        version: "0.4.2",
        dependencies: { "@antelopejs/b": "^1.0.0" },
      }),
    });
    const resolved = runStep(text, "Resolve release version", directory, {
      PATH: `${fakeNpm}:${process.env.PATH ?? ""}`,
      MODE: "pull-request",
      PULL_REQUEST: "12",
      GITHUB_SHA: "f".repeat(40),
      FAKE_LATEST: "0.4.2",
      FAKE_NEXT_HEAD: sha,
      FAKE_PUBLISHED: "",
      ...hermeticGit,
    });
    const version = `0.0.0-pr.12.1.g${sha.slice(0, 7)}`;
    assert.equal(resolved.outputs, `version=${version}\n`);
    const preview = publishPreview(text, directory, version, {
      TAG: "pr-12",
      PINS: "",
    });
    assert.equal(preview.status, 0, preview.stderr);
    assert.deepEqual(preview.publication, {
      manifest: {
        name: "@antelopejs/x",
        version,
        dependencies: { "@antelopejs/b": "^1.0.0" },
        gitHead: sha,
      },
      args: ["publish", "--tag", "pr-12"],
    });
  });
  test("a public pull request preview installs the pinned pkg-pr-new and runs it on the package with the pull request version", () => {
    const installer = join(root, "pkg-pr-new-installer");
    mkdirSync(installer);
    const installed = join(root, "pkg-pr-new-install.log");
    writeFileSync(
      join(installer, "npm"),
      `#!/bin/sh\nprintf '%s\\n' "$@" > '${installed}'\n`,
    );
    chmodSync(join(installer, "npm"), 0o755);
    const install = runStep(text, "Install pkg.pr.new", root, {
      PATH: `${installer}:${process.env.PATH ?? ""}`,
    });
    assert.equal(install.status, 0, install.stderr);
    assert.deepEqual(readText(installed).trimEnd().split("\n"), [
      "install",
      "--no-save",
      "--no-audit",
      "--no-fund",
      "--prefix",
      join(root, "pkg-pr-new"),
      "pkg-pr-new@0.0.94",
    ]);

    const bin = join(root, "pkg-pr-new", "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "pkg-pr-new"),
      '#!/bin/sh\nprintf \'%s\\n\' "$PWD" "$@" > "$PKG_PR_NEW_LOG"\n',
    );
    chmodSync(join(bin, "pkg-pr-new"), 0o755);
    const manifest = {
      name: "@antelopejs/x",
      version: "0.4.2",
      dependencies: {
        "@antelopejs/interface-x": "workspace:^",
        "@antelopejs/b": "catalog:",
      },
    };
    const { directory } = repository(`release-pkg-pr-new`, {
      "package.json": `${JSON.stringify(manifest)}\n`,
    });
    const log = join(root, "pkg-pr-new-publish.log");
    const version = "0.0.0-pr.12.3.gabc1234";
    const published = runStep(text, "Publish to pkg.pr.new", directory, {
      VERSION: version,
      PKG_PR_NEW_LOG: log,
    });
    assert.equal(published.status, 0, published.stderr);
    const [cwd = "", ...args] = readText(log).trimEnd().split("\n");
    assert.equal(realpathSync(cwd), realpathSync(directory));
    assert.deepEqual(args, ["publish", "--pnpm", "--comment=update", "."]);
    assert.deepEqual(parseObject(readText(join(directory, "package.json"))), {
      ...manifest,
      version,
    });
  });
});

describe("release-npm.yml pull request previews of a workspace", () => {
  test("a public pull request preview of a workspace publishes every released package of it to pkg.pr.new in one call, from the job of the first released directory, since pkg.pr.new takes one publish per workflow run", () => {
    const bin = join(root, "pkg-pr-new", "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "pkg-pr-new"),
      '#!/bin/sh\nprintf \'%s\\n\' "$PWD" "$@" > "$PKG_PR_NEW_LOG"\n',
    );
    chmodSync(join(bin, "pkg-pr-new"), 0o755);
    const manifest = (
      name: string,
      dependencies: Record<string, string> = {},
    ) => `${JSON.stringify({ name, version: "0.1.0", dependencies })}\n`;
    const { directory } = repository(`release-pkg-pr-new-workspace`, {
      "package.json": JSON.stringify({ name: "workspace", private: true }),
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/dms/package.json": manifest("@antelopejs/dms", {
        "@antelopejs/interface-dms": "workspace:^",
      }),
      "packages/a-internal/package.json": JSON.stringify({
        name: "@antelopejs/a-internal",
        version: "0.1.0",
        private: true,
      }),
      "packages/a-internal/.release-it.json": "{}\n",
      "packages/dms/.release-it.json": "{}\n",
      "packages/dms/playground/package.json": manifest("playground"),
      "packages/interface-dms/package.json": manifest(
        "@antelopejs/interface-dms",
      ),
      "packages/interface-dms/.release-it.json": "{}\n",
      "packages/interface-dms-builder/package.json": manifest(
        "@antelopejs/interface-dms-builder",
      ),
      "packages/interface-dms-builder/.release-it.json": "{}\n",
    });
    const version = "0.0.0-pr.12.3.gabc1234";
    const publish = (member: string) => {
      const log = join(root, `pkg-pr-new-${member.replaceAll("/", "-")}.log`);
      const result = runStep(
        text,
        "Publish to pkg.pr.new",
        join(directory, member),
        { VERSION: version, PKG_PR_NEW_LOG: log, WORKSPACE_DIRECTORY: "." },
      );
      assert.equal(result.status, 0, result.stderr);
      return {
        ...result,
        call: existsSync(log) ? readText(log).trimEnd().split("\n") : null,
      };
    };
    const sibling = publish("packages/interface-dms");
    assert.equal(sibling.call, null);
    assert.match(
      sibling.stdout,
      /^::notice::The job of packages\/dms publishes the pkg\.pr\.new previews of every released package of this workspace/m,
    );
    const first = publish("packages/dms");
    assert.deepEqual(first.call?.slice(1), [
      "publish",
      "--pnpm",
      "--comment=update",
      ".",
      "../interface-dms",
      "../interface-dms-builder",
    ]);
    assert.equal(
      realpathSync(first.call?.[0] ?? ""),
      realpathSync(join(directory, "packages", "dms")),
    );
    const versions = [
      "a-internal",
      "dms",
      "dms/playground",
      "interface-dms",
      "interface-dms-builder",
    ].map(
      (name) =>
        parseObject(
          readText(join(directory, "packages", name, "package.json")),
        )["version"],
    );
    assert.deepEqual(versions, ["0.1.0", version, "0.1.0", version, version]);
  });
});
