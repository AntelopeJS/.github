import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { Json } from "../ci-metrics/json.ts";
import {
  artifactName,
  changedOutput,
  packageOutput,
  workflowJob,
} from "./helpers/workflow.ts";

const SCRIPT = path.join(import.meta.dirname, "interface-consumers.ts");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "interface-consumers-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const repositories = path.join(root, "repositories");
/** Points git at <repositories>/Fixture/<name>.git when the script names https://github.com/Fixture/<name>.git. */
const env = {
  ...process.env,
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: `url.file://${repositories}/.insteadOf`,
  GIT_CONFIG_VALUE_0: "https://github.com/",
};

function sh(command: string, args: readonly string[], cwd: string): void {
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8" });
  assert.equal(
    result.status,
    0,
    `${command} ${args.join(" ")}: ${result.stderr}`,
  );
}

function writeFiles(directory: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    fs.writeFileSync(path.join(directory, file), text);
  }
}

const commit = (directory: string, ...args: string[]) =>
  sh(
    "git",
    [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--quiet",
      ...args,
    ],
    directory,
  );

/** A repository of the Fixture organization, one commit holding the files. */
function repository(name: string, files: Record<string, string>): void {
  const directory = path.join(repositories, "Fixture", `${name}.git`);
  writeFiles(directory, files);
  sh("git", ["init", "--quiet", "--initial-branch=main"], directory);
  sh("git", ["add", "."], directory);
  commit(directory, "-m", "init");
}

const INTERFACE_MANIFEST = JSON.stringify({
  name: "@fixture/interface",
  version: "1.0.0",
  type: "module",
  main: "index.js",
  repository: {
    type: "git",
    url: "git+https://github.com/Fixture/interface.git",
  },
});

/** The interface directory and its tarball, packed from an `index.js` of `source`. */
function packInterface(name: string, source: string) {
  const directory = path.join(root, name);
  writeFiles(directory, {
    "package.json": INTERFACE_MANIFEST,
    "index.js": source,
  });
  sh("pnpm", ["pack", "--pack-destination", directory], directory);
  return {
    directory,
    tarball: path.join(directory, "fixture-interface-1.0.0.tgz"),
  };
}

const current = packInterface("current", "export function greet() {}\n");
const broken = packInterface("broken", "export function welcome() {}\n");

/** A consumer whose default branch resolves the interface to the released one, `current`. */
const consumerManifest = (name: string) =>
  JSON.stringify({
    name,
    private: true,
    type: "module",
    dependencies: { "@fixture/interface": `file:${current.tarball}` },
    scripts: { typecheck: "node build.js" },
  });

repository("consumer", {
  "package.json": consumerManifest("consumer"),
  "build.js": 'import { greet } from "@fixture/interface";\ngreet();\n',
  "pnpm-workspace.yaml":
    'overrides:\n  "@fixture/interface-catalog": 1.0.0\n  "@fixture/host>@fixture/interface": "$@fixture/interface"\n',
});
/** The `pnpm.overrides` of two consumers. pnpm 10 reads no override of `pnpm-workspace.yaml` beside them, whatever package they name. */
const manifestOverrides = {
  "manifest-same": { "@fixture/interface": `file:${current.tarball}` },
  "manifest-other": { "@fixture/unrelated": "1.0.0" },
};
for (const [name, overrides] of Object.entries(manifestOverrides))
  repository(name, {
    "package.json": JSON.stringify({
      ...JSON.parse(consumerManifest(name)),
      pnpm: { overrides },
    }),
    "build.js": 'import { greet } from "@fixture/interface";\ngreet();\n',
  });
repository("build-only", {
  "package.json": JSON.stringify({
    ...JSON.parse(consumerManifest("build-only")),
    scripts: { build: "node build.js" },
  }),
  "build.js": 'import { greet } from "@fixture/interface";\ngreet();\n',
});
repository("red", {
  "package.json": consumerManifest("red"),
  "build.js":
    'import { greet } from "@fixture/interface";\ngreet();\nundefinedHelper();\n',
});
repository("nested", {
  "package.json": JSON.stringify({ name: "nested", private: true }),
  "packages/app/package.json": JSON.stringify({
    name: "app",
    devDependencies: { "@fixture/interface": "1.0.0" },
  }),
});
repository("other", {
  "package.json": JSON.stringify({
    name: "other",
    dependencies: { "@fixture/unrelated": "1.0.0" },
  }),
});

const runScript = (...args: string[]) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    env,
    encoding: "utf8",
  });

/** The pnpm 10 that consumers still pin. */
const pnpm10 = process.env.PNPM ?? "";
assert.ok(fs.existsSync(pnpm10), "PNPM names the pnpm 10 the tests run");

test("discover lists the repositories whose manifests depend on the interface, and skips the interface's own without cloning it", () => {
  const result = runScript(
    "discover",
    current.directory,
    path.join(root, "discover"),
    "interface",
    "consumer",
    "nested",
    "other",
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ["consumer", "nested"]);
});

test("discover fails and prints no list when a repository cannot be cloned", () => {
  const result = runScript(
    "discover",
    current.directory,
    path.join(root, "discover-missing"),
    "consumer",
    "missing",
    "nested",
  );
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /git clone .*missing\.git .* failed in/);
});

test("check passes when the consumer builds against the packed interface, in place of its own overrides of the interface", () => {
  const result = runScript(
    "check",
    current.directory,
    current.tarball,
    path.join(root, "check-current"),
    "consumer",
  );
  assert.equal(result.status, 0, result.stderr);
});

test("check fails when the packed interface drops an export the consumer imports", () => {
  const result = runScript(
    "check",
    broken.directory,
    broken.tarball,
    path.join(root, "check-broken"),
    "consumer",
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /does not provide an export named 'greet'/);
});

test("check fails on a dropped export under pnpm 10 when the consumer's package.json holds overrides of its own", () => {
  for (const name of Object.keys(manifestOverrides)) {
    const result = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "check",
        broken.directory,
        broken.tarball,
        path.join(root, "check-pnpm-10"),
        name,
      ],
      {
        cwd: root,
        env: {
          ...env,
          PATH: `${path.dirname(pnpm10)}${path.delimiter}${process.env.PATH ?? ""}`,
        },
        encoding: "utf8",
      },
    );
    assert.notEqual(result.status, 0, name);
    assert.match(
      result.stderr,
      /does not provide an export named 'greet'/,
      name,
    );
  }
});

test("check fails on a dropped export when the consumer has a build script and no typecheck script", () => {
  const result = runScript(
    "check",
    broken.directory,
    broken.tarball,
    path.join(root, "check-build-only"),
    "build-only",
  );
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, /does not provide an export named 'greet'/);
});

test("check reports a consumer already red on its default branch and passes, whatever the packed interface does", () => {
  const result = runScript(
    "check",
    broken.directory,
    broken.tarball,
    path.join(root, "check-red"),
    "red",
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /^::warning::red is already red: its default branch fails without this change, so it is not counted\.$/m,
  );
});

/** A checkout whose last commit touches `file`, as `actions/checkout` leaves a pull request with fetch-depth 2. */
function checkoutTouching(name: string, file: string): string {
  const directory = path.join(root, name);
  writeFiles(directory, {
    "src/index.ts": "export {};\n",
    "README.md": "# interface\n",
  });
  sh("git", ["init", "--quiet", "--initial-branch=main"], directory);
  sh("git", ["add", "."], directory);
  commit(directory, "-m", "base");
  fs.appendFileSync(path.join(directory, file), "// changed\n");
  commit(directory, "-am", "change");
  return directory;
}

test("the discover job runs on every event, so a call that checks nothing ends in success and not skipped", () => {
  assert.deepEqual(
    workflowJob("discover").filter((line) => /^ {4}(if|needs):/.test(line)),
    [],
  );
});

test("the changed step checks no consumer on a schedule, a push or a dispatch, whatever the last commit touches", () => {
  const checkout = checkoutTouching("event-schedule", "src/index.ts");
  for (const event of ["schedule", "push", "workflow_dispatch"]) {
    assert.equal(changedOutput(event, checkout, env), "changed=false\n", event);
  }
});

test("the changed step checks the consumers of a pull request or a merge group that touches the public files, and only then", () => {
  const touching = checkoutTouching("event-public", "src/index.ts");
  const readme = checkoutTouching("event-readme", "README.md");
  for (const event of ["pull_request", "merge_group"]) {
    assert.equal(changedOutput(event, touching, env), "changed=true\n", event);
    assert.equal(changedOutput(event, readme, env), "changed=false\n", event);
  }
});

/** The manifest and files of an interface as its base commit holds them, with a `prepack` that ships `src` as `dist`. */
const BASE_MANIFEST = {
  name: "@fixture/interface",
  version: "1.0.0",
  files: ["dist"],
  scripts: { prepack: "cp -r src dist", postinstall: "true" },
};
const BASE_FILES = {
  "package.json": JSON.stringify(BASE_MANIFEST),
  "src/index.js": "export function greet() {}\n",
};

/** Whether the consumers are skipped when `change` lands on `base`. */
function packsTheSame(
  name: string,
  base: Record<string, string>,
  change: Record<string, string>,
): boolean {
  const directory = path.join(root, `package-${name}`);
  sh("git", ["init", "--quiet", "--initial-branch=main", directory], root);
  for (const files of [base, change]) {
    writeFiles(directory, files);
    if (files["package.json"] !== undefined)
      sh("pnpm", ["install", "--lockfile-only"], directory);
    sh("git", ["add", "."], directory);
    commit(directory, "-m", "commit");
  }
  const output = packageOutput(directory, env);
  assert.match(output, /^same=(true|false)\n$/);
  return output === "same=true\n";
}

const UNPACKABLE = {
  "package.json": JSON.stringify({
    ...BASE_MANIFEST,
    scripts: { prepack: "exit 1" },
  }),
};

test("a change of what only the interface's own repository reads packs the same package, so no consumer is checked", () => {
  const manifest = JSON.stringify({
    ...BASE_MANIFEST,
    scripts: { ...BASE_MANIFEST.scripts, test: "node --test" },
    devDependencies: { "@fixture/other": `file:${current.tarball}` },
  });
  assert.equal(
    packsTheSame("same", BASE_FILES, {
      "package.json": manifest,
      "src/index.js": BASE_FILES["src/index.js"],
      "README.md": "shipped, but read by no build\n",
      "notes.txt": "not shipped\n",
    }),
    true,
  );
});

test("a change of a shipped file, of the manifest or of an install script a consumer runs checks the consumers", () => {
  const manifest = (change: Record<string, Json>) => ({
    "package.json": JSON.stringify({ ...BASE_MANIFEST, ...change }),
  });
  const changes = {
    edited: { "src/index.js": "export function welcome() {}\n" },
    added: { "src/extra.js": "export {};\n" },
    exports: manifest({ exports: { default: "./b.js", import: "./a.js" } }),
    peers: manifest({ peerDependenciesMeta: { x: { optional: true } } }),
    postinstall: manifest({
      scripts: { ...BASE_MANIFEST.scripts, postinstall: "exit 0" },
    }),
  };
  for (const [name, change] of Object.entries(changes))
    assert.equal(packsTheSame(name, BASE_FILES, change), false, name);
});

test("a new order of the conditions of exports checks the consumers, since the first match wins", () => {
  const withExports = (exports: Json) => ({
    "package.json": JSON.stringify({ ...BASE_MANIFEST, exports }),
  });
  assert.equal(
    packsTheSame(
      "order",
      {
        ...BASE_FILES,
        ...withExports({ import: "./dist/a.js", default: "./dist/b.js" }),
      },
      withExports({ default: "./dist/b.js", import: "./dist/a.js" }),
    ),
    false,
  );
});

test("a base commit that does not pack checks the consumers", () => {
  assert.equal(
    packsTheSame("unpackable", { ...BASE_FILES, ...UNPACKABLE }, BASE_FILES),
    false,
  );
});

test("two callers in one run, one per interface directory, upload and download their own tarball", () => {
  const dms = "packages/interface-dms";
  const builder = "packages/interface-dms-builder";
  for (const job of ["discover", "consumer"]) {
    assert.equal(artifactName(job, "."), "interface-tarball", job);
    assert.equal(
      artifactName(job, dms),
      "interface-tarball-packages-interface-dms",
      job,
    );
    assert.notEqual(artifactName(job, dms), artifactName(job, builder), job);
  }
  assert.equal(
    artifactName("discover", builder),
    artifactName("consumer", builder),
  );
  for (const job of ["discover", "consumer"]) {
    assert.ok(
      workflowJob(job).includes(
        "          name: ${{ steps.artifact.outputs.name }}",
      ),
      job,
    );
    assert.ok(
      !workflowJob(job).includes("          name: interface-tarball"),
      job,
    );
  }
});
