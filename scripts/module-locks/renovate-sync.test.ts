import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { runInNewContext } from "node:vm";
import { readText } from "./helpers/read.ts";
import { SYNC_PATH, syncRepository } from "./helpers/sync.ts";
import { git, nextRun, repoFile, repository, root, runStep, write } from "./helpers/workflow.ts";
import { nestedWorkspace, WORKSPACE_LOCK, workspacePnpm } from "./helpers/workspaces.ts";

const renovateSync = repoFile(".github/workflows/ci-renovate-sync.yml");
const DETECT = "Detect a dependency bump";
const SYNC = "Run antelopejs-sync and the format script";
const APPLY = "Apply the sync output";
const CREDENTIALS = "Require the release app secrets";
const ALIGN = "Align oxfmt and oxlint with the peers of @antelopejs/tooling-configs";
const INSTALL = "Install dependencies, and each nested workspace the root install leaves without node_modules";

const renovateBranch = (dir: string, files: Record<string, string>): void => {
  git(dir, "checkout", "-qb", "renovate/bump");
  write(dir, files);
  git(dir, "commit", "-qam", "chore(deps): bump");
};

describe("ci-renovate-sync.yml", () => {

  test("syncs a bump that only moves a lockfile, such as a patch of @antelopejs/core", () => {
    const dir = syncRepository("antelopejs-sync", "README.md");
    renovateBranch(dir, { "pnpm-lock.yaml": "core: 1.24.8\n" });

    assert.equal(runStep(renovateSync, DETECT, dir, { BASE_REF: "main" }).outputs.bumped, "true");
  });

  test("leaves a bump that changes no manifest or lockfile alone", () => {
    const dir = syncRepository("antelopejs-sync", "README.md");
    renovateBranch(dir, { "README.md": "Tested with 1.24.8\n" });

    assert.equal(runStep(renovateSync, DETECT, dir, { BASE_REF: "main" }).outputs.bumped, undefined);
  });

  test("runs the repository's own sync script, so its profile is the one its sync:check reads", () => {
    for (const [script, written] of [
      ["antelopejs-sync", "synced \n"],
      ["antelopejs-sync --profile template", "synced --profile template\n"],
    ]) {
      const dir = syncRepository(script, "AGENTS.md");

      const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

      assert.equal(sync.status, 0, sync.stdout);
      assert.equal(sync.outputs.changed, "true");
      assert.equal(readText(join(dir, "AGENTS.md")), written);
    }
  });

  const formatRepository = (format: string, source: string): string => {
    const dir = syncRepository(undefined, "AGENTS.md");
    write(dir, { "package.json": `${JSON.stringify({ name: "app", scripts: { format } })}\n`, "src/index.ts": source });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "format script");
    return dir;
  };

  test("commits the reformat of an oxfmt bump, so the pull request lands with the files it formats", () => {
    const dir = formatRepository("printf 'export const a = [1, 2];\\n' > src/index.ts", "export const a = [\n  1,\n  2\n];\n");

    const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

    assert.equal(sync.status, 0, sync.stdout);
    assert.equal(sync.outputs.changed, "true");
    assert.equal(readText(join(dir, "src/index.ts")), "export const a = [1, 2];\n");
  });

  test("formats after the sync, so the reformat of a file the sync wrote lands with it", () => {
    const dir = syncRepository("antelopejs-sync", "AGENTS.md");
    write(dir, { "package.json": `${JSON.stringify({ name: "app", scripts: { sync: "antelopejs-sync", format: "sed -i 's/  */ /g' AGENTS.md" } })}\n`, "AGENTS.md": "old\n" });
    git(dir, "commit", "-qam", "format script");
    write(dir, { "node_modules/.bin/antelopejs-sync": '#!/usr/bin/env bash\necho "synced    by  sync" > AGENTS.md\n' });

    const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

    assert.equal(sync.status, 0, sync.stdout);
    assert.equal(sync.outputs.changed, "true");
    assert.equal(readText(join(dir, "AGENTS.md")), "synced by sync\n");
  });

  test("commits nothing when the format script leaves every file as it is", () => {
    const dir = formatRepository("true", "export const a = 1;\n");

    const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

    assert.equal(sync.status, 0, sync.stdout);
    assert.equal(sync.outputs.changed, undefined);
  });

  test("commits a formatter rewrite that changes more than whitespace, such as a quote or comma rewrite", () => {
    const dir = formatRepository("printf 'export const a = \"x\";\\n' > src/index.ts", "export const a = 'x';\n");

    const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

    assert.equal(sync.status, 0, sync.stdout);
    assert.equal(sync.outputs.changed, "true");
    assert.equal(readText(join(dir, "src/index.ts")), 'export const a = "x";\n');
  });

  test("pushes nothing when the format script runs a lint fix, adds, deletes or changes the mode of a file", () => {
    for (const format of [
      "oxlint --fix; printf 'export const a = 1;\\n' > src/index.ts",
      "rm src/index.ts",
      "echo x > src/new.ts",
      "chmod +x src/index.ts",
    ]) {
      const dir = formatRepository(format, "export let a = 1;\n");

      const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

      assert.notEqual(sync.status, 0, format);
      assert.match(sync.stdout, /::error::The format script changes more than a formatter rewrites/);
      assert.equal(sync.outputs.changed, undefined);
    }
  });

  test("pushes nothing when the format script calls a script that runs a lint fix", () => {
    const dir = syncRepository(undefined, "AGENTS.md");
    const scripts = { format: "pnpm run fix && oxfmt", fix: "oxlint --fix" };
    write(dir, { "package.json": `${JSON.stringify({ name: "app", scripts })}\n`, "src/index.ts": "export let a = 1;\n" });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "format script");
    write(dir, { "node_modules/.bin/oxlint": "#!/usr/bin/env bash\necho 'export const a = 1;' > src/index.ts\n", "node_modules/.bin/oxfmt": "#!/usr/bin/env bash\ntrue\n" });

    const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

    assert.notEqual(sync.status, 0, sync.stdout);
    assert.equal(sync.outputs.changed, undefined);
  });

  test("runs only on a Renovate pull request from this repository", () => {
    const lines = renovateSync.split("\n");
    const start = lines.findIndex((line) => line.trim() === "if: >-");
    const condition = lines
      .slice(start + 1, lines.findIndex((line, index) => index > start && line.trim().startsWith("runs-on:")))
      .map((line) => line.trim())
      .filter((line) => !line.startsWith("#"))
      .join(" ")
      .replace(/==/g, "===");
    const runs = (event: string, head: string, fork: string): boolean =>
      runInNewContext(condition, {
        startsWith: (text: string, prefix: string) => text.startsWith(prefix),
        github: { event_name: event, head_ref: head, repository: "AntelopeJS/app", event: { pull_request: { head: { repo: { full_name: fork } } } } },
      }) === true;

    assert.equal(runs("pull_request", "renovate/oxfmt", "AntelopeJS/app"), true);
    assert.equal(runs("pull_request", "fix/oxfmt", "AntelopeJS/app"), false);
    assert.equal(runs("pull_request", "renovate/oxfmt", "someone/app"), false);
    assert.equal(runs("merge_group", "renovate/oxfmt", "AntelopeJS/app"), false);
  });

  test("changes nothing in a repository without a sync script", () => {
    const sync = runStep(renovateSync, SYNC, syncRepository(undefined, "AGENTS.md"), SYNC_PATH);

    assert.equal(sync.status, 0, sync.stdout);
    assert.equal(sync.outputs.changed, undefined);
  });

  test("hands the sync output to the push job as a patch, workflow files included", () => {
    const dir = syncRepository("antelopejs-sync", ".github/workflows/release.yml");

    const sync = runStep(renovateSync, SYNC, dir, SYNC_PATH);

    assert.equal(sync.status, 0, sync.stdout);
    assert.equal(sync.outputs.changed, "true");
    assert.match(readText(join(sync.temp, "renovate-sync.patch")), /\+\+\+ b\/\.github\/workflows\/release\.yml/);
  });
});

describe("ci-renovate-sync.yml oxfmt and oxlint alignment", () => {
  const manifest = (toolingConfigs: string): string => `${JSON.stringify({ name: "app", devDependencies: { "@antelopejs/tooling-configs": toolingConfigs, oxfmt: "0.81.0", oxlint: "1.96.0" } }, null, 2)}\n`;
  const consumer = (bumped: boolean) => {
    const dir = repository({ "package.json": manifest("~0.11.0"), "pnpm-lock.yaml": "a\n" });
    write(dir, {
      "node_modules/@antelopejs/tooling-configs/package.json": `${JSON.stringify({ peerDependencies: { oxfmt: "^0.81.0 || ^0.82.0", oxlint: "1.96.0 || 1.98.0" } })}\n`,
    });
    git(dir, "checkout", "-qb", "renovate/antelopejs-tooling-configs");
    write(dir, bumped ? { "package.json": manifest("~0.12.0") } : { "pnpm-lock.yaml": "b\n" });
    git(dir, "commit", "-qam", "chore(deps): bump");
    const bin = join(dir, "..", `npm-bin-${nextRun()}`);
    mkdirSync(bin);
    writeFileSync(join(bin, "npm"), `#!/usr/bin/env bash\ncase "$2" in oxfmt@*) echo '["0.81.0","0.82.1"]';; oxlint@*) echo '"1.98.0"';; esac\n`);
    chmodSync(join(bin, "npm"), 0o755);
    return { dir, env: { ...SYNC_PATH, PATH: `${bin}:${SYNC_PATH.PATH}`, BASE_REF: "main" } };
  };

  test("moves oxfmt and oxlint to the newest versions the new tooling-configs peers accept", () => {
    const { dir, env } = consumer(true);

    const align = runStep(renovateSync, ALIGN, dir, env);

    assert.equal(align.status, 0, align.stdout + align.stderr);
    // SAFETY: the step rewrites a package.json written by manifest(), whose devDependencies map names to version strings.
    const { devDependencies } = JSON.parse(readText(join(dir, "package.json"))) as { devDependencies: Record<string, string> };
    assert.equal(devDependencies.oxfmt, "0.82.1");
    assert.equal(devDependencies.oxlint, "1.98.0");
    assert.equal(devDependencies["@antelopejs/tooling-configs"], "~0.12.0");
  });

  test("leaves oxfmt and oxlint alone when the pull request does not bump tooling-configs", () => {
    const { dir, env } = consumer(false);

    const align = runStep(renovateSync, ALIGN, dir, env);

    assert.equal(align.status, 0, align.stdout + align.stderr);
    assert.equal(readText(join(dir, "package.json")), manifest("~0.11.0"));
  });
});

describe("ci-renovate-sync.yml nested workspaces", () => {
  test("installs each nested workspace the root install leaves without node_modules, so cloud's format script finds the prettier of frontend-vue", () => {
    const dir = syncRepository(undefined, "AGENTS.md");
    write(dir, { ...nestedWorkspace("frontend-vue"), ...nestedWorkspace("packages/app"), "antelope-lock/@antelopejs/api@1.0.0/pnpm-lock.yaml": "lockfileVersion: '9.0'\n" });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "nested workspaces");
    write(dir, { "packages/app/node_modules/.modules.yaml": "{}\n" });
    const pnpm = workspacePnpm();

    const install = runStep(renovateSync, INSTALL, dir, pnpm.env);

    assert.equal(install.status, 0, install.stdout + install.stderr);
    assert.deepEqual(pnpm.calls(), [". install --frozen-lockfile --reporter=silent", "frontend-vue install --frozen-lockfile --reporter=silent"]);
  });

  test("warns and goes on when a nested workspace fails to install, since the format script may never run in it", () => {
    const dir = syncRepository(undefined, "AGENTS.md");
    write(dir, { ...nestedWorkspace("playground"), ...nestedWorkspace("web") });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "nested workspaces");
    write(dir, { "playground/broken": "" });
    const pnpm = workspacePnpm();

    const install = runStep(renovateSync, INSTALL, dir, pnpm.env);

    assert.equal(install.status, 0, install.stdout + install.stderr);
    assert.ok(pnpm.calls().includes("web install --frozen-lockfile --reporter=silent"));
    assert.match(install.stdout, /^::warning::pnpm install --frozen-lockfile failed in playground: a format script that runs there fails\.$/m);
  });

  test("locks again a nested workspace whose lockfile the root install rewrote, so dms-marketing keeps the importers its pnpm-workspace.yaml lists", () => {
    const dir = syncRepository(undefined, "AGENTS.md");
    write(dir, {
      ...nestedWorkspace("packages/dms-marketing", WORKSPACE_LOCK),
      ...nestedWorkspace("packages/dms-marketing/playground"),
      "package.json": `${JSON.stringify({ name: "app", scripts: { sync: "printf 'importers: [.]\\n' > packages/dms-marketing/pnpm-lock.yaml" } })}\n`,
    });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "nested workspaces");
    const pnpm = workspacePnpm();

    const sync = runStep(renovateSync, SYNC, dir, pnpm.env);

    assert.equal(sync.status, 0, sync.stdout + sync.stderr);
    assert.equal(readText(join(dir, "packages/dms-marketing/pnpm-lock.yaml")), WORKSPACE_LOCK);
    assert.equal(git(dir, "status", "--porcelain"), "");
    assert.ok(pnpm.calls().includes("packages/dms-marketing install --lockfile-only --reporter=silent"));
    assert.ok(!pnpm.calls().some((call) => call.startsWith("packages/dms-marketing/playground ")));
  });

  test("locks no nested workspace without a pnpm-lock.yaml, and reads a folder named with glob characters literally", () => {
    const dir = syncRepository(undefined, "AGENTS.md");
    write(dir, {
      "packages/bare/package.json": '{"name":"nested"}\n',
      "packages/bare/pnpm-workspace.yaml": "packages:\n  - .\n",
      ...nestedWorkspace("packages/a[1]"),
    });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "nested workspaces");
    write(dir, { "packages/bare/package.json": '{"name":"nested","version":"1"}\n', "packages/a[1]/package.json": '{"name":"nested","version":"1"}\n' });
    const pnpm = workspacePnpm();

    const sync = runStep(renovateSync, SYNC, dir, pnpm.env);

    assert.equal(sync.status, 0, sync.stdout + sync.stderr);
    assert.ok(pnpm.calls().includes("packages/a[1] install --lockfile-only --reporter=silent"));
    assert.ok(!pnpm.calls().some((call) => call.startsWith("packages/bare ")));
    assert.ok(!existsSync(join(dir, "packages/bare/pnpm-lock.yaml")));
  });
});

describe("ci-renovate-sync.yml push job", () => {
  let patches = 0;
  const pushCheckout = (synced: Record<string, string>) => {
    const dir = syncRepository(undefined, "AGENTS.md");
    renovateBranch(dir, { "pnpm-lock.yaml": "core: 1.24.8\n" });
    write(dir, synced);
    git(dir, "add", "-A");
    patches += 1;
    const patch = join(root, `push-${patches}.patch`);
    writeFileSync(patch, `${git(dir, "diff", "--cached", "--binary")}\n`);
    git(dir, "reset", "-q", "--hard");
    return { dir, patch };
  };

  const RENOVATE = { HEAD_REF: "renovate/antelopejs-tooling-configs-0.x" };

  test("applies an action change, which the app token pushes without a workflows permission", () => {
    const { dir, patch } = pushCheckout({ ".github/actions/setup/action.yml": "name: x\n" });

    const apply = runStep(renovateSync, APPLY, dir, { ...RENOVATE, PATCH: patch });

    assert.equal(apply.status, 0, apply.stdout);
    assert.equal(git(dir, "diff", "--cached", "--name-only"), ".github/actions/setup/action.yml");
    assert.equal(apply.outputs.workflows, undefined);
  });

  test("applies the workflows antelopejs-sync writes on a Renovate branch, and asks the app token for workflows: write", () => {
    const owned = [".github/workflows/ci.yml", ".github/workflows/next-sync.yml", ".github/workflows/release.yml"];
    const { dir, patch } = pushCheckout({ "AGENTS.md": "synced\n", ...Object.fromEntries(owned.map((path): [string, string] => [path, "name: x\n"])) });

    const apply = runStep(renovateSync, APPLY, dir, { ...RENOVATE, PATCH: patch });

    assert.equal(apply.status, 0, apply.stdout);
    assert.deepEqual(git(dir, "diff", "--cached", "--name-only").split("\n"), [...owned, "AGENTS.md"].sort());
    assert.equal(apply.outputs.workflows, "write");
  });

  test("refuses a patch that touches a workflow antelopejs-sync does not write, so it is not pushed", () => {
    for (const path of [".github/workflows/deploy.yml", ".GitHub/Workflows/ci.yml", ".github/workflows/ci.yaml", ".github/workflows/é.yml", ".github/workflows/a\"b.yml"]) {
      const { dir, patch } = pushCheckout({ "AGENTS.md": "synced\n", ".github/workflows/ci.yml": "name: x\n", [path]: "name: x\n" });
      const summary = join(root, "summary.md");
      writeFileSync(summary, "");

      const apply = runStep(renovateSync, APPLY, dir, { ...RENOVATE, PATCH: patch, GITHUB_STEP_SUMMARY: summary });

      assert.notEqual(apply.status, 0, path);
      assert.match(apply.stdout, /::error::The sync output changes a workflow file antelopejs-sync does not write; nothing pushed\./);
      assert.ok(readText(summary).includes(`- ${path}`));
      assert.ok(!readText(summary).includes("- .github/workflows/ci.yml\n"), path);
      assert.equal(apply.outputs.workflows, undefined);
    }
  });

  test("refuses a workflow antelopejs-sync writes when the branch is not a Renovate branch", () => {
    for (const branch of ["fix/ci", "main", "x-renovate/ci"]) {
      const { dir, patch } = pushCheckout({ ".github/workflows/ci.yml": "name: x\n" });
      const summary = join(root, "summary.md");
      writeFileSync(summary, "");

      const apply = runStep(renovateSync, APPLY, dir, { HEAD_REF: branch, PATCH: patch, GITHUB_STEP_SUMMARY: summary });

      assert.notEqual(apply.status, 0, branch);
      assert.ok(readText(summary).includes("- .github/workflows/ci.yml"), branch);
      assert.equal(apply.outputs.workflows, undefined);
    }
  });

  test("refuses a patch that renames a workflow away", () => {
    const dir = syncRepository(undefined, "AGENTS.md");
    write(dir, { ".github/workflows/old.yml": "name: old\n" });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "workflow");
    git(dir, "mv", ".github/workflows/old.yml", "docs.yml");
    const patch = join(root, "rename.patch");
    writeFileSync(patch, `${git(dir, "diff", "--cached", "--binary")}\n`);
    git(dir, "reset", "-q", "--hard");

    const apply = runStep(renovateSync, APPLY, dir, { ...RENOVATE, PATCH: patch, GITHUB_STEP_SUMMARY: join(root, "summary.md") });

    assert.notEqual(apply.status, 0);
  });

  test("applies a sync output outside workflow paths", () => {
    const { dir, patch } = pushCheckout({ "AGENTS.md": "synced\n" });

    const apply = runStep(renovateSync, APPLY, dir, { ...RENOVATE, PATCH: patch });

    assert.equal(apply.status, 0, apply.stdout);
    assert.equal(git(dir, "diff", "--cached", "--name-only"), "AGENTS.md");
  });

  test("pushes nothing and names the secrets unless both release app secrets are forwarded", () => {
    const dir = syncRepository(undefined, "AGENTS.md");
    const secrets = (id: string, key: string) => runStep(renovateSync, CREDENTIALS, dir, { RELEASE_APP_ID: id, RELEASE_APP_PRIVATE_KEY: key });

    assert.equal(secrets("1", "key").status, 0);
    for (const [id, key] of [["", ""], ["1", ""], ["", "key"]]) {
      const missing = secrets(id, key);

      assert.notEqual(missing.status, 0, `RELEASE_APP_ID=${id} RELEASE_APP_PRIVATE_KEY=${key}`);
      assert.match(missing.stdout, /::error::The sync output was not pushed: the job that calls ci-renovate-sync\.yml must forward RELEASE_APP_ID and RELEASE_APP_PRIVATE_KEY\./);
    }
  });
});
