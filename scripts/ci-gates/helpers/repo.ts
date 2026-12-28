import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";

/** The scratch folder every test repository, cache and fake command lives in. */
export const root = mkdtempSync(join(tmpdir(), "ci-gates-"));
after(() => rmSync(root, { recursive: true, force: true }));

/** The environment of a gate run that keeps its downloads in `cache` and reads the inputs and diff base from the repository. */
export const env = (
  cache: string,
  extra: Record<string, string> = {},
): NodeJS.ProcessEnv => ({
  ...process.env,
  ANTELOPEJS_CI_INPUTS: "",
  ANTELOPEJS_DIFF_BASE: "",
  ANTELOPEJS_CI_CACHE: cache,
  ...extra,
});

/** The trimmed output of `git args` in `cwd`, once it exited 0. */
export function git(cwd: string, ...args: string[]): string {
  const result = spawnSync(
    "git",
    [
      "-c",
      "user.name=ci",
      "-c",
      "user.email=ci@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

/** Writes each of `files` under `dir` with `mode`. */
export function write(
  dir: string,
  files: Record<string, string>,
  mode = 0o644,
): void {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
    chmodSync(join(dir, file), mode);
  }
}

/** The text of `file`. */
export const read = (file: string): string => readFileSync(file, "utf8");

/** A clone on a branch of its own, and the commit of the remote default branch it started from. */
export interface Checkout {
  cwd: string;
  base: string;
}

/** A repository whose `main` holds `files`, cloned with `main` as its remote default branch, on a branch with one commit of `changed`. */
export function repo(
  name: string,
  files: Record<string, string>,
  changed: Record<string, string> = { "src/change.ts": "export {};\n" },
): Checkout {
  const upstream = join(root, `${name}-upstream`);
  mkdirSync(upstream);
  git(upstream, "init", "--quiet", "--initial-branch=main");
  write(upstream, { "README.md": "# Example\n", ...files });
  git(upstream, "add", "--all");
  git(upstream, "commit", "--quiet", "-m", "base");
  const cwd = join(root, name);
  git(root, "clone", "--quiet", upstream, cwd);
  git(cwd, "switch", "--quiet", "-c", "feat/x");
  write(cwd, changed);
  git(cwd, "add", "--all");
  git(cwd, "commit", "--quiet", "-m", "change");
  return { cwd, base: git(cwd, "rev-parse", "main") };
}

/** A workflow whose `ci` job calls ci-node.yml with the `with:` lines of `inputs`. */
export const ciCaller = (inputs: string): string =>
  [
    "on: pull_request",
    "jobs:",
    "  ci:",
    "    uses: AntelopeJS/.github/.github/workflows/ci-node.yml@v2",
    "    with:",
    ...inputs.split("\n").map((line) => `      ${line}`),
    "",
  ].join("\n");

/** A folder of fake commands to put first on the `PATH`, each logging its arguments to `<command>.log` beside it and exiting with its code. */
export function fakes(name: string, commands: Record<string, number>): string {
  const bin = join(root, `${name}-bin`);
  for (const [command, code] of Object.entries(commands)) {
    write(
      bin,
      {
        [command]: `#!/usr/bin/env bash\necho "$*" >> "${join(bin, `${command}.log`)}"\necho "${command} said no"\nexit ${code}\n`,
      },
      0o755,
    );
  }
  return bin;
}
