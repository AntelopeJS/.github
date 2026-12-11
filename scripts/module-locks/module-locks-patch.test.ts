import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  nextRun,
  repository,
  root,
  runStep,
  git,
  write,
  type StepResult,
} from "./helpers/workflow.ts";
import { CHECK, lock, refresh } from "./helpers/module-locks.ts";

function refreshPatchChecks(): void {
  const checkPatch = (dir: string, patch: string): StepResult => {
    const temp = join(root, `patch-${nextRun()}`);
    mkdirSync(join(temp, "module-locks"), { recursive: true });
    writeFileSync(join(temp, "module-locks", "refresh.patch"), patch);
    return runStep(refresh, CHECK, dir, { RUNNER_TEMP: temp });
  };
  const staged = (dir: string, change: () => void): string => {
    change();
    git(dir, "add", "-A");
    const patch = spawnSync("git", ["diff", "--cached", "--binary"], {
      cwd: dir,
      encoding: "utf8",
    }).stdout;
    git(dir, "reset", "-q", "--hard");
    return patch;
  };
  const base = (): string =>
    repository({
      ...lock("antelope-lock", "@antelopejs/api@1.0.0"),
      "package.json": '{"name":"app"}\n',
      "antelope.config.ts": "export default {};\n",
    });

  test("passes a refresh that moves locks, ranges and other files, and leaves the checkout alone", () => {
    const dir = base();
    const patch = staged(dir, () => {
      rmSync(join(dir, "antelope-lock"), { recursive: true });
      write(dir, {
        ...lock("antelope-lock", "@antelopejs/api@1.1.0"),
        "package.json": '{"name":"app","version":"1"}\n',
        "antelope.config.ts": "export default { a: 1 };\n",
        "pnpm-lock.yaml": "x\n",
      });
    });
    const check = checkPatch(dir, patch);
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.equal(git(dir, "status", "--porcelain"), "");
  });

  const refused: [string, (dir: string) => void, RegExp][] = [
    [
      "a workflow",
      (dir) => write(dir, { ".github/workflows/x.yml": "on: push\n" }),
      /\.github\/workflows\/x\.yml, which is under \.github/,
    ],
    [
      "a symlink",
      (dir) => symlinkSync("/etc/passwd", join(dir, "antelope-lock", "link")),
      /antelope-lock\/link, which is a symlink/,
    ],
    [
      "a submodule",
      (dir) => {
        mkdirSync(join(dir, "vendor", "x"), { recursive: true });
        git(join(dir, "vendor", "x"), "init", "-q");
        git(
          join(dir, "vendor", "x"),
          "commit",
          "-q",
          "--allow-empty",
          "-m",
          "x",
        );
      },
      /vendor\/x, which is a submodule/,
    ],
    [
      "a .gitmodules",
      (dir) => write(dir, { ".gitmodules": '[submodule "x"]\n' }),
      /\.gitmodules, which is under \.github or declares submodules/,
    ],
  ];
  for (const [name, change, message] of refused) {
    test(`refuses ${name}`, () => {
      const dir = base();
      const check = checkPatch(
        dir,
        staged(dir, () => change(dir)),
      );
      assert.notEqual(check.status, 0);
      assert.match(check.stdout, message);
      assert.match(check.stdout, /Nothing was pushed/);
    });
  }

  for (const [name, path] of [
    ["a path outside the checkout", "../outside"],
    ["a path under .git", ".git/hooks/post-checkout"],
  ]) {
    test(`refuses ${name}`, () => {
      const dir = base();
      const check = checkPatch(
        dir,
        `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+x\n`,
      );
      assert.notEqual(check.status, 0);
      assert.match(check.stdout, /::error::The refresh patch does not apply/);
      assert.equal(existsSync(join(dir, path)), false);
    });
  }
}
describe(
  "module-locks-refresh.yml checks the refresh patch before it pushes",
  refreshPatchChecks,
);
