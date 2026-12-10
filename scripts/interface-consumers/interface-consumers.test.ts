import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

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
  assert.equal(result.status, 0, `${command} ${args.join(" ")}: ${result.stderr}`);
}

function writeFiles(directory: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    fs.writeFileSync(path.join(directory, file), text);
  }
}

/** A repository of the Fixture organization, one commit holding the files. */
function repository(name: string, files: Record<string, string>): void {
  const directory = path.join(repositories, "Fixture", `${name}.git`);
  writeFiles(directory, files);
  sh("git", ["init", "--quiet", "--initial-branch=main"], directory);
  sh("git", ["add", "."], directory);
  sh("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", "init"], directory);
}

const INTERFACE_MANIFEST = JSON.stringify({
  name: "@fixture/interface",
  version: "1.0.0",
  type: "module",
  main: "index.js",
  repository: { type: "git", url: "git+https://github.com/Fixture/interface.git" },
});

/** The interface directory and its tarball, packed from an `index.js` of `source`. */
function packInterface(name: string, source: string) {
  const directory = path.join(root, name);
  writeFiles(directory, { "package.json": INTERFACE_MANIFEST, "index.js": source });
  sh("pnpm", ["pack", "--pack-destination", directory], directory);
  return { directory, tarball: path.join(directory, "fixture-interface-1.0.0.tgz") };
}

const CONSUMER_MANIFEST = JSON.stringify({
  name: "consumer",
  private: true,
  type: "module",
  dependencies: { "@fixture/interface": "1.0.0" },
  scripts: { typecheck: "node build.js" },
});

repository("consumer", {
  "package.json": CONSUMER_MANIFEST,
  "build.js": 'import { greet } from "@fixture/interface";\ngreet();\n',
  "pnpm-workspace.yaml": 'overrides:\n  "@fixture/interface-catalog": 1.0.0\n  "@fixture/host>@fixture/interface": "$@fixture/interface"\n',
});
repository("nested", {
  "package.json": JSON.stringify({ name: "nested", private: true }),
  "packages/app/package.json": JSON.stringify({ name: "app", devDependencies: { "@fixture/interface": "1.0.0" } }),
});
repository("other", { "package.json": JSON.stringify({ name: "other", dependencies: { "@fixture/unrelated": "1.0.0" } }) });

const current = packInterface("current", "export function greet() {}\n");
const broken = packInterface("broken", "export function welcome() {}\n");

const runScript = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root, env, encoding: "utf8" });

test("discover lists the repositories whose manifests depend on the interface, and skips the interface's own without cloning it", () => {
  const result = runScript("discover", current.directory, path.join(root, "discover"), "interface", "consumer", "nested", "other");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ["consumer", "nested"]);
});

test("check passes when the consumer builds against the packed interface, in place of its own overrides of the interface", () => {
  const result = runScript("check", current.directory, current.tarball, path.join(root, "check-current"), "consumer");
  assert.equal(result.status, 0, result.stderr);
});

test("check fails when the packed interface drops an export the consumer imports", () => {
  const result = runScript("check", broken.directory, broken.tarball, path.join(root, "check-broken"), "consumer");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /does not provide an export named 'greet'/);
});
