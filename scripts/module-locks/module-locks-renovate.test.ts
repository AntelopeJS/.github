import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "../release-train/helpers/read.ts";
import {
  nextRun,
  repository,
  root,
  runStep,
  git,
  write,
  type StepResult,
} from "./helpers/workflow.ts";
import {
  COMMIT,
  COPY,
  LOCK_COMMIT,
  PRUNE,
  RUN,
  WAIT,
  lock,
  renovate,
} from "./helpers/module-locks.ts";

function bump(
  files: Record<string, string>,
  bumped: Record<string, string>,
  recorded: Record<string, string>,
) {
  const dir = repository(files);
  git(dir, "checkout", "-qb", "renovate/antelopejs-modules");
  write(dir, bumped);
  git(dir, "commit", "-qam", "bump");
  write(dir, recorded);
  return { dir, prune: runStep(renovate, PRUNE, dir, { BASE_REF: "main" }) };
}

describe("module-locks-renovate.yml replaced versions", () => {
  test("deletes the lock of a replaced version that starts its line", () => {
    const { dir, prune } = bump(
      {
        versions: "1.0.0\n",
        ...lock("antelope-lock", "@antelopejs/api@1.0.0"),
      },
      { versions: "1.1.0\n" },
      lock("antelope-lock", "@antelopejs/api@1.1.0"),
    );

    assert.equal(prune.status, 0, prune.stderr);
    assert.match(
      git(dir, "status", "--porcelain"),
      /^D {2}antelope-lock\/@antelopejs\/api@1\.0\.0\//m,
    );
  });

  test("keeps a lock whose version the diff only mentions inside a longer version", () => {
    const { dir, prune } = bump(
      {
        "antelope.test.ts":
          'package: "@antelopejs/api",\n  version: "11.0.0",\n',
        ...lock("antelope-lock", "@antelopejs/api@1.0.0"),
      },
      {
        "antelope.test.ts":
          'package: "@antelopejs/api",\n  version: "11.1.0",\n',
      },
      lock("antelope-lock", "@antelopejs/api@11.1.0"),
    );

    assert.equal(prune.status, 0, prune.stderr);
    assert.equal(
      git(dir, "status", "--porcelain", "--untracked-files=all"),
      "?? antelope-lock/@antelopejs/api@11.1.0/pnpm-lock.yaml",
    );
  });

  test("matches prerelease and build versions on word boundaries, and ignores partial matches with trailing suffixes", () => {
    const { dir, prune } = bump(
      {
        "antelope.test.ts":
          'a: "1.0.0-next.1+b2",\nb: "1.0.0-alpha",\nc: "v1.0.0",\nd: "1.0.0.1",\n',
        ...lock("antelope-lock", "@antelopejs/api@1.0.0-next.1+b2"),
        ...lock("antelope-lock", "@antelopejs/api@1.0.0"),
      },
      {
        "antelope.test.ts":
          'a: "1.0.0-next.2+b3",\nb: "2.0.0-alpha",\nc: "v2.0.0",\nd: "2.0.0.1",\n',
      },
      lock("antelope-lock", "@antelopejs/api@1.0.0-next.2+b3"),
    );

    assert.equal(prune.status, 0, prune.stderr);
    assert.equal(
      git(dir, "status", "--porcelain", "--untracked-files=all"),
      [
        "D  antelope-lock/@antelopejs/api@1.0.0-next.1+b2/pnpm-lock.yaml",
        "?? antelope-lock/@antelopejs/api@1.0.0-next.2+b3/pnpm-lock.yaml",
      ].join("\n"),
    );
  });
});

describe("module-locks-renovate.yml locks", () => {
  test("deletes the lock of the version a pin replaced, in the folder of the new lock only", () => {
    const stack = (api: string): string =>
      `package: "@antelopejs/api",\n  version: "${api}",\npackage: "@antelopejs/mongodb",\n  version: "2.0.0",\n`;
    const { dir, prune } = bump(
      {
        "packages/m/src/test/antelope-modules.ts": stack("1.0.0"),
        ...lock("packages/m/antelope-lock", "@antelopejs/api@1.0.0"),
        ...lock("packages/m/antelope-lock", "@antelopejs/mongodb@2.0.0"),
        ...lock("antelope-lock", "@antelopejs/api@1.0.0"),
      },
      { "packages/m/src/test/antelope-modules.ts": stack("1.1.0") },
      lock("packages/m/antelope-lock", "@antelopejs/api@1.1.0"),
    );

    assert.equal(prune.status, 0, prune.stderr);
    assert.match(
      prune.stdout,
      /Deleted packages\/m\/antelope-lock\/@antelopejs\/api@1\.0\.0: the bump replaces 1\.0\.0\./,
    );
    assert.equal(
      git(dir, "status", "--porcelain", "--untracked-files=all"),
      [
        "D  packages/m/antelope-lock/@antelopejs/api@1.0.0/pnpm-lock.yaml",
        "?? packages/m/antelope-lock/@antelopejs/api@1.1.0/pnpm-lock.yaml",
      ].join("\n"),
    );
  });

  test("copies only module lock files from the artifacts, and refuses anything else", () => {
    const dir = repository(lock("antelope-lock", "@antelopejs/api@1.0.0"));
    const artifacts = (files: Record<string, string>) => {
      const temp = mkdtempSync(join(root, "artifacts-"));
      write(join(temp, "module-locks-artifacts"), files);
      return { RUNNER_TEMP: temp };
    };

    const copied = runStep(
      renovate,
      COPY,
      dir,
      artifacts(
        lock("packages/m/antelope-lock", "@antelopejs/api@1.1.0", "recorded\n"),
      ),
    );
    assert.equal(copied.status, 0, copied.stderr);
    assert.equal(
      readText(
        join(
          dir,
          "packages/m/antelope-lock/@antelopejs/api@1.1.0/pnpm-lock.yaml",
        ),
      ),
      "recorded\n",
    );

    for (const path of [
      ".git/hooks/post-commit",
      "antelope-lock/.git/hooks/x@1/post-commit",
      "src/index.ts",
      "antelope-lock/@antelopejs/api@1.1.0/nested/pnpm-lock.yaml",
      "antelope-lock/@antelopejs/api@1.1.0/.gitattributes",
    ]) {
      const refused = runStep(
        renovate,
        COPY,
        dir,
        artifacts({ [path]: "#!/bin/sh\n" }),
      );
      assert.equal(refused.status, 1, path);
      assert.match(
        refused.stdout,
        /::error::The module-locks artifacts hold .*, which is not a module lock file/,
        path,
      );
    }
  });

  test("refuses a lock whose folder or file the branch holds as a symlink, so nothing is written outside antelope-lock", () => {
    for (const [link, target] of [
      ["antelope-lock/@antelopejs/api@1.1.0", "../../.git/hooks"],
      [
        "antelope-lock/@antelopejs/api@1.1.0/marker",
        "../../../.git/hooks/marker",
      ],
    ]) {
      const dir = repository({ "README.md": "base\n" });
      mkdirSync(dirname(join(dir, link)), { recursive: true });
      symlinkSync(target, join(dir, link));
      const temp = mkdtempSync(join(root, "artifacts-"));
      write(join(temp, "module-locks-artifacts"), {
        "antelope-lock/@antelopejs/api@1.1.0/marker": "marker\n",
      });

      const refused = runStep(renovate, COPY, dir, { RUNNER_TEMP: temp });

      assert.equal(refused.status, 1, link);
      assert.match(refused.stdout, /or goes through a symlink/, link);
      assert.equal(existsSync(join(dir, ".git/hooks/marker")), false, link);
    }
  });
});

describe("module-locks-renovate.yml commit", () => {
  test("commits the locks without running git hooks, and stops after two lock commits on the branch", () => {
    const { dir } = bump(
      {
        "README.md": "base\n",
        ...lock("antelope-lock", "@antelopejs/api@1.0.0"),
      },
      { "README.md": "bump\n" },
      {},
    );
    const author = {
      AUTHOR: "41898282+github-actions[bot]@users.noreply.github.com",
      MESSAGE: LOCK_COMMIT,
      BASE_REF: "main",
    };
    const record = (version: string): StepResult => {
      write(dir, lock("antelope-lock", `@antelopejs/api@${version}`));
      return runStep(renovate, COMMIT, dir, author);
    };

    write(dir, {
      ".git/hooks/post-commit": `#!/bin/sh\ntouch "${join(dir, "hook-ran")}"\n`,
    });
    chmodSync(join(dir, ".git/hooks/post-commit"), 0o755);

    for (const version of ["1.1.0", "1.2.0"]) {
      const commit = record(version);
      assert.equal(commit.status, 0, commit.stderr);
      assert.equal(commit.outputs.committed, "true");
    }
    assert.equal(
      git(dir, "log", "-1", "--format=%an <%ae> %s"),
      `github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com> ${LOCK_COMMIT}`,
    );

    assert.equal(existsSync(join(dir, "hook-ran")), false);
    const head = git(dir, "rev-parse", "HEAD");

    const third = record("1.3.0");
    assert.equal(third.status, 1);
    assert.equal(third.outputs.committed, undefined);
    assert.equal(git(dir, "rev-parse", "HEAD"), head);
    assert.match(
      third.stdout,
      /::error::The checks recorded module locks again after 2 lock commits on this branch/,
    );
  });

  test("leaves a lock no removed line names, such as the version a range resolved to", () => {
    const { dir, prune } = bump(
      {
        "antelope.config.ts":
          'package: "@antelopejs/api",\n  version: "^1.0.0",\n',
        ...lock("antelope-lock", "@antelopejs/api@1.0.3"),
      },
      {
        "antelope.config.ts":
          'package: "@antelopejs/api",\n  version: "^1.1.0",\n',
      },
      lock("antelope-lock", "@antelopejs/api@1.1.2"),
    );

    assert.equal(prune.status, 0, prune.stderr);
    assert.equal(
      git(dir, "status", "--porcelain", "--untracked-files=all"),
      "?? antelope-lock/@antelopejs/api@1.1.2/pnpm-lock.yaml",
    );
  });
});

describe("module-locks-renovate.yml Checks-Passed", () => {
  test("marks the lock commit Checks-Passed only when no job of the run failed but on the module locks", () => {
    const job = (
      name: string,
      status: string,
      conclusion: string | null,
      failedSteps: string[] = [],
      runner = "runner-2",
    ) => ({
      name,
      status,
      conclusion,
      runner_name: runner,
      steps: [
        { name: "Run tests", conclusion: "success" },
        ...failedSteps.map((step) => ({ name: step, conclusion: "failure" })),
      ],
    });
    const verdict = (...jobs: ReturnType<typeof job>[]) =>
      runStep(renovate, RUN, root, {
        GH_REPO: "AntelopeJS/example",
        GITHUB_RUN_ID: "41",
        RUNNER_NAME: "runner-1",
        GH_JOBS: JSON.stringify({ jobs }),
      });
    const self = job(
      "module-locks / Commit the module locks",
      "in_progress",
      null,
      [],
      "runner-1",
    );

    const passed = verdict(
      job("ci / Node .nvmrc", "completed", "failure", [
        "Check that the module locks are committed",
      ]),
      job("backend (builder:a)", "completed", "failure", [
        "Run AntelopeJS/.github/.github/actions/module-locks-committed@v2",
      ]),
      job("ci / checks", "completed", "failure", [
        "Fail when a job failed, was cancelled or did not run",
      ]),
      job("verdict", "completed", "failure", ["Fail"]),
      job("ci / Extra shards", "completed", "skipped"),
      job("renovate-sync / Renovate sync", "completed", "failure", [
        "Run antelopejs-sync and the format script",
      ]),
      job("renovate-sync / Push the Renovate sync", "completed", "failure", [
        "Apply the sync output",
      ]),
      self,
    );
    assert.equal(passed.status, 0, passed.stderr);
    assert.equal(passed.outputs.passed, "true");

    for (const other of [
      job("ci / Node .nvmrc", "completed", "failure", ["Run tests"]),
      job("ci / Node 22", "completed", "failure", [
        "Run tests",
        "Check that the module locks are committed",
      ]),
      job("ci / Node 20", "completed", "failure"),
      job("ci / Extra", "completed", "cancelled"),
      job("e2e (1)", "in_progress", null),
    ]) {
      const failed = verdict(
        job("ci / Node 24", "completed", "success"),
        other,
        self,
      );
      assert.equal(failed.status, 0, failed.stderr);
      assert.equal(failed.outputs.passed, undefined, other.name);
      assert.match(
        failed.stdout,
        new RegExp(
          `^${other.name.replace(/[()]/g, "\\$&")}: ${other.conclusion ?? other.status}$`,
          "m",
        ),
      );
    }

    const { dir } = bump(
      { "README.md": "base\n" },
      { "README.md": "bump\n" },
      lock("antelope-lock", "@antelopejs/api@1.1.0"),
    );
    const trailer =
      "Checks-Passed: https://github.com/AntelopeJS/example/actions/runs/41";
    const commit = runStep(renovate, COMMIT, dir, {
      AUTHOR: "41898282+github-actions[bot]@users.noreply.github.com",
      MESSAGE: LOCK_COMMIT,
      BASE_REF: "main",
      PASSED: trailer,
    });
    assert.equal(commit.status, 0, commit.stderr);
    assert.equal(
      git(dir, "log", "-1", "--format=%s%n%(trailers:only)"),
      `${LOCK_COMMIT}\n${trailer}`,
    );
  });
});

describe("module-locks-renovate.yml wait", () => {
  test("waits for the jobs of the run that still run before it pushes, so the lock commit cancels none of them", () => {
    const bin = join(root, `wait-bin-${nextRun()}`);
    mkdirSync(bin);
    const calls = join(bin, "calls");
    writeFileSync(
      join(bin, "gh"),
      `#!/usr/bin/env bash
echo x >> "${calls}"
status=in_progress
[ "$(wc -l < "${calls}")" -lt "\${RUNNING_CALLS}" ] || status=completed
jobs='{"jobs":[{"name":"module-locks / Commit the module locks","status":"in_progress","runner_name":"runner-1"},{"name":"verdict","status":"in_progress","runner_name":"runner-3"},{"name":"release","status":"'$status'","runner_name":""},{"name":"e2e (1)","status":"'$status'","runner_name":"runner-2"},{"name":"ci / Node .nvmrc","status":"completed","runner_name":"runner-4"}]}'
while [ "$#" -gt 0 ] && [ "$1" != --jq ]; do shift; done
jq -r "$2" <<< "$jobs"
`,
    );
    writeFileSync(join(bin, "sleep"), "#!/usr/bin/env bash\n");
    chmodSync(join(bin, "gh"), 0o755);
    chmodSync(join(bin, "sleep"), 0o755);
    const wait = (running: number, seconds: string): StepResult => {
      writeFileSync(calls, "");
      return runStep(renovate, WAIT, root, {
        PATH: `${bin}:${process.env.PATH}`,
        GH_REPO: "AntelopeJS/example",
        GITHUB_RUN_ID: "41",
        RUNNER_NAME: "runner-1",
        RUNNING_CALLS: String(running),
        WAIT_SECONDS: seconds,
      });
    };

    const waited = wait(3, "1800");
    assert.equal(waited.status, 0, waited.stderr);
    assert.equal(readText(calls).split("\n").filter(Boolean).length, 3);

    const timedOut = wait(1000, "0");
    assert.equal(timedOut.status, 0, timedOut.stderr);
    assert.match(timedOut.stdout, /::notice::e2e \(1\) still runs/);
    assert.match(timedOut.stdout, /::notice::release still runs/);

    writeFileSync(join(bin, "gh"), "#!/usr/bin/env bash\nexit 1\n");
    const unreadable = runStep(renovate, WAIT, root, {
      PATH: `${bin}:${process.env.PATH}`,
      GH_REPO: "AntelopeJS/example",
      GITHUB_RUN_ID: "41",
      RUNNER_NAME: "runner-1",
      WAIT_SECONDS: "1800",
    });
    assert.equal(unreadable.status, 0, unreadable.stderr);
    assert.match(
      unreadable.stdout,
      /::warning::The jobs of the run could not be read/,
    );
  });
});
