import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import {
  commit,
  fakeSystem,
  git,
  manifest,
  pulls,
  repository,
  short,
  tip,
} from "./fixtures.ts";
import { readSource } from "./git.ts";
import { resolveRevision } from "./git-checkout.ts";
import { main } from "./train.ts";

describe("plan partial clones and nested releases", () => {
  test("a blob:none clone keeps the squash commit of a pull request whose head it lacks, and fetches nothing", () => {
    const ids = { squash: "", head: "" };
    const remote = repository("partial-remote", (path) => {
      git(path, "config", "uploadpack.allowFilter", "true");
      git(path, "config", "uploadpack.allowAnySHA1InWant", "true");
      commit(path, "feat: first", {
        "package.json": manifest("partial", "0.1.0"),
      });
      git(path, "tag", "v0.1.0");
      git(path, "checkout", "--quiet", "-b", "task");
      ids.head = commit(path, "fix(io): wip", { "src/io.ts": "export {};\n" });
      git(path, "update-ref", "refs/pull/7/head", ids.head);
      git(path, "checkout", "--quiet", "main");
      git(path, "branch", "--quiet", "-D", "task");
      ids.squash = commit(path, "fix(io): retry the reads (#7)", {
        "src/io.ts": "export {};\n",
      });
    });
    const clone = join(dirname(remote), "partial-clone");
    git(
      dirname(remote),
      "clone",
      "--quiet",
      "--filter=blob:none",
      `file://${remote}`,
      clone,
    );
    const { system } = fakeSystem();
    const from = { repository: clone, slug: "AntelopeJS/partial" };
    const merged = [
      { number: 7, mergeCommit: ids.squash, head: ids.head, branch: "" },
    ];
    const source = readSource(system, from, resolveRevision(system, from), {
      directory: ".",
      nested: [],
      siblings: [],
      merged,
    });
    assert.deepEqual(
      source.notes.map((note) => note.subject),
      ["fix(io): retry the reads (#7)"],
    );
    assert.notEqual(
      spawnSync("git", [
        "-C",
        clone,
        "--no-lazy-fetch",
        "cat-file",
        "-e",
        `${ids.head}^{commit}`,
      ]).status,
      0,
    );
  });
  test("the release commits of a nested package give the root package no release", () => {
    const workspace = repository("nested-release", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("nested-root", "0.20.2"),
        "packages/automation/package.json": manifest(
          "nested-automation",
          "0.11.1",
          { dependencies: { "@antelopejs/x": "0.2.0-next.1.gabc1234" } },
        ),
        "packages/automation/.release-it.json": {
          git: { tagName: "automation-v${version}" },
        },
      });
      git(path, "tag", "v0.20.2");
      git(path, "tag", "automation-v0.11.1");
      commit(path, "fix(deps): depend on the stable @antelopejs/x", {
        "packages/automation/package.json": manifest(
          "nested-automation",
          "0.11.1",
          { dependencies: { "@antelopejs/x": ">=0.2.0 <0.3.0" } },
        ),
        "pnpm-lock.yaml": "x\n",
      });
      commit(path, "chore(release): v0.11.2", {
        "packages/automation/package.json": manifest(
          "nested-automation",
          "0.11.2",
        ),
        "packages/automation/CHANGELOG.md": "x\n",
      });
      git(path, "tag", "automation-v0.11.2");
    });
    const { system, output } = fakeSystem();
    assert.equal(
      main(["plan", workspace, `${workspace}:packages/automation`], system),
      0,
    );
    assert.equal(
      output(),
      "Release plan from main, nothing to release\n\nUnchanged: @antelopejs/nested-root, @antelopejs/nested-automation\n",
    );
  });
});

describe("plan squash commit levels", () => {
  test("a squash commit releases at the level of the commits its pull request brought, whatever its title", () => {
    const squashed = (name: string, title: string) =>
      repository(name, (path) => {
        commit(path, "feat: first", {
          "package.json": manifest(name, "0.4.2"),
        });
        git(path, "tag", "v0.4.2");
        git(path, "checkout", "--quiet", "-b", "query");
        commit(
          path,
          "feat(query)!: rename ReadCursor.next to ReadCursor.read",
          { "src/cursor.ts": "export {};\n" },
        );
        const head = commit(path, "fix(query): batch reads", {
          "src/batch.ts": "export {};\n",
        });
        git(path, "checkout", "--quiet", "main");
        git(path, "merge", "--quiet", "--squash", "query");
        git(
          path,
          "commit",
          "--quiet",
          "-m",
          title,
          "-m",
          "Batch reads and cursor fixes.",
        );
        pulls[`AntelopeJS/${name}`] = [
          {
            number: 122,
            mergeCommit: { oid: git(path, "rev-parse", "HEAD") },
            headRefOid: head,
          },
        ];
      });
    const plan = (path: string): string => {
      const { system, output } = fakeSystem();
      assert.equal(main(["plan", path], system), 0);
      return output().split("\n").slice(2, 6).join("\n");
    };
    const titled = squashed(
      "squash-titled",
      "feat(query): batch reads and cursor fixes (#122)",
    );
    assert.equal(
      plan(titled),
      [
        `1. @antelopejs/squash-titled 0.4.2 -> 0.5.0 (minor)  AntelopeJS/squash-titled@${short(tip(titled))}`,
        "     fix(query): batch reads",
        "     feat(query)!: rename ReadCursor.next to ReadCursor.read",
        "",
      ].join("\n"),
    );
    const untitled = squashed("squash-untitled", "Batch reads (#122)");
    assert.match(
      plan(untitled),
      /^1\. @antelopejs\/squash-untitled 0\.4\.2 -> 0\.5\.0 \(minor\) /,
    );

    const firstHead = git(untitled, "rev-parse", "query");
    commit(untitled, "chore(release): v0.5.0", {
      "package.json": manifest("squash-untitled", "0.5.0"),
    });
    git(untitled, "tag", "v0.5.0");
    git(untitled, "checkout", "--quiet", "query");
    git(untitled, "merge", "--quiet", "--no-ff", "--no-edit", "main");
    const secondHead = commit(untitled, "fix(query): close the cursor", {
      "src/close.ts": "export {};\n",
    });
    git(untitled, "checkout", "--quiet", "main");
    git(untitled, "merge", "--quiet", "--squash", "query");
    git(untitled, "commit", "--quiet", "-m", "Close the cursor (#130)");
    git(untitled, "update-ref", "refs/remotes/origin/main", "HEAD");
    pulls["AntelopeJS/squash-untitled"] = [
      {
        number: 130,
        mergeCommit: { oid: tip(untitled) },
        headRefOid: secondHead,
      },
      {
        number: 122,
        mergeCommit: { oid: git(untitled, "rev-parse", "v0.5.0^") },
        headRefOid: firstHead,
      },
    ];
    assert.equal(
      plan(untitled),
      [
        `1. @antelopejs/squash-untitled 0.5.0 -> 0.5.1 (patch)  AntelopeJS/squash-untitled@${short(tip(untitled))}`,
        "     fix(query): close the cursor",
        "",
      ].join("\n"),
    );
  });
});

describe("plan pins on an unchanged dependency", () => {
  test("a pin moves to an unchanged dependency's stable only when that stable tag holds the preview's commit", () => {
    let cursor = "";
    const dependency = repository("hotfixed", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("hotfixed", "0.4.1"),
      });
      git(path, "tag", "v0.4.1");
      git(path, "checkout", "--quiet", "-b", "cursor");
      cursor = commit(path, "chore(cursor): add the cursor", {
        "src/cursor.ts": "export {};\n",
      });
      git(path, "checkout", "--quiet", "main");
      commit(path, "fix: hotfix", { "src/hotfix.ts": "export {};\n" });
      commit(path, "chore(release): v0.4.2", {
        "package.json": manifest("hotfixed", "0.4.2"),
      });
      git(path, "tag", "v0.4.2");
      git(path, "merge", "--quiet", "--squash", "cursor");
      git(
        path,
        "commit",
        "--quiet",
        "-m",
        "chore(cursor): add the cursor (#9)",
      );
      pulls["AntelopeJS/hotfixed"] = [
        {
          number: 9,
          mergeCommit: { oid: git(path, "rev-parse", "HEAD") },
          headRefOid: cursor,
        },
      ];
    });
    const dependent = repository("pins-hotfixed", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("pins-hotfixed", "1.8.6", {
          dependencies: {
            "@antelopejs/hotfixed": `0.4.2-next.2.g${short(cursor)}`,
          },
        }),
      });
      git(path, "tag", "v1.8.6");
      commit(path, "fix: x", { "x.ts": "export {};\n" });
    });
    const plan = (): string => {
      const { system, output } = fakeSystem();
      assert.equal(main(["plan", dependency, dependent], system), 0);
      return output();
    };
    assert.match(
      plan(),
      new RegExp(
        `\n     depends on preview @antelopejs/hotfixed@0\\.4\\.2-next\\.2\\.g${short(cursor)}, whose stable 0\\.4\\.2 does not contain commit ${short(cursor)}\n`,
      ),
    );
    commit(dependency, "chore(release): v0.4.3", {
      "package.json": manifest("hotfixed", "0.4.3"),
    });
    git(dependency, "tag", "v0.4.3");
    git(dependency, "update-ref", "refs/remotes/origin/main", "HEAD");
    assert.match(
      plan(),
      new RegExp(
        `\n     @antelopejs/hotfixed 0\\.4\\.2-next\\.2\\.g${short(cursor)} -> >=0\\.4\\.3 <0\\.5\\.0\n`,
      ),
    );
  });
});

describe("plan pins on a deleted branch", () => {
  test("a pin moves when only the merged pull request on GitHub still holds its commit", () => {
    let head = "";
    const remote = repository("deleted-branch", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("deleted-branch", "0.4.2"),
      });
      git(path, "tag", "v0.4.2");
      git(path, "checkout", "--quiet", "-b", "work/cursor");
      head = commit(path, "fix(query): new cursor", {
        "src/cursor.ts": "export {};\n",
      });
      git(path, "checkout", "--quiet", "main");
      const squash = commit(path, "fix(query): new cursor (#12)", {
        "src/cursor.ts": "export {};\n",
      });
      git(path, "update-ref", "refs/pull/12/head", head);
      git(path, "branch", "--quiet", "-D", "work/cursor");
      pulls["AntelopeJS/deleted-branch"] = [
        { number: 12, mergeCommit: { oid: squash }, headRefOid: head },
      ];
    });
    const clone = join(dirname(remote), "deleted-branch-clone");
    git(dirname(remote), "clone", "--quiet", `file://${remote}`, clone);
    git(
      clone,
      "remote",
      "set-url",
      "origin",
      "https://github.com/AntelopeJS/deleted-branch.git",
    );
    const dependent = repository("pins-deleted-branch", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("pins-deleted-branch", "1.8.6", {
          dependencies: {
            "@antelopejs/deleted-branch": `0.4.3-next.2.g${short(head)}`,
          },
        }),
      });
      git(path, "tag", "v1.8.6");
    });
    const { system, output, errors } = fakeSystem();
    assert.equal(main(["plan", clone, dependent], system), 0, errors());
    assert.ok(
      output().includes(
        `     @antelopejs/deleted-branch 0.4.3-next.2.g${short(head)} -> >=0.4.3 <0.5.0\n`,
      ),
      output(),
    );
  });
});

describe("plan git version", () => {
  test("a git that cannot look for a commit without fetching it stops the plan instead of reading the title alone", () => {
    const path = repository("old-git", (created) => {
      commit(created, "feat: first", {
        "package.json": manifest("old-git", "0.4.2"),
      });
      git(created, "tag", "v0.4.2");
      const squash = commit(created, "feat(q): batch reads (#1)", {
        "src/q.ts": "export {};\n",
      });
      pulls["AntelopeJS/old-git"] = [
        { number: 1, mergeCommit: { oid: squash }, headRefOid: squash },
      ];
    });
    const { system, output, errors } = fakeSystem();
    const oldGit: typeof system = {
      ...system,
      run: (command, args, options) =>
        command === "git" && args.includes("--no-lazy-fetch")
          ? {
              status: 129,
              stdout: "",
              stderr: "unknown option: --no-lazy-fetch\n",
            }
          : system.run(command, args, options),
    };
    assert.equal(main(["plan", path], oldGit), 1, output());
    assert.match(errors(), /git 2\.45 or later/);
  });
});

describe("plan stale checkouts", () => {
  test("a local checkout whose origin/<branch> lacks the head of a merged pull request stops the plan instead of reading the title alone", () => {
    const ids = { squash: "", head: "" };
    const remote = repository("stale", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("stale", "0.4.2"),
      });
      git(path, "tag", "v0.4.2");
      git(path, "branch", "query");
    });
    const clone = join(dirname(remote), "stale-clone");
    git(dirname(remote), "clone", "--quiet", `file://${remote}`, clone);
    git(
      clone,
      "remote",
      "set-url",
      "origin",
      "https://github.com/AntelopeJS/stale.git",
    );
    git(remote, "checkout", "--quiet", "query");
    ids.head = commit(
      remote,
      "feat(query)!: rename ReadCursor.next to ReadCursor.read",
      { "src/cursor.ts": "export {};\n" },
    );
    git(remote, "checkout", "--quiet", "main");
    git(remote, "merge", "--quiet", "--squash", "query");
    git(
      remote,
      "commit",
      "--quiet",
      "-m",
      "feat(query): batch reads and cursor fixes (#122)",
    );
    ids.squash = tip(remote);
    git(
      clone,
      "fetch",
      "--quiet",
      `file://${remote}`,
      "main:refs/remotes/origin/main",
    );
    pulls["AntelopeJS/stale"] = [
      {
        number: 122,
        mergeCommit: { oid: ids.squash },
        headRefOid: ids.head,
        headRefName: "main",
      },
    ];
    const elsewhere = fakeSystem();
    assert.equal(
      main(["plan", clone], elsewhere.system),
      0,
      "a fork's or a reused branch's head that GitHub's branch does not hold keeps the squash commit",
    );
    assert.match(elsewhere.output(), /0\.4\.2 -> 0\.4\.3 \(patch\)/);
    pulls["AntelopeJS/stale"] = [
      {
        number: 122,
        mergeCommit: { oid: ids.squash },
        headRefOid: ids.head,
        headRefName: "query",
      },
    ];
    const unreachable = fakeSystem({}, { compareDown: true });
    assert.equal(main(["plan", clone], unreachable.system), 1);
    assert.match(
      unreachable.errors(),
      new RegExp(
        `^gh api repos/AntelopeJS/stale/compare/${ids.head}\\.\\.\\.query failed, so the plan cannot tell whether query holds commit ${short(ids.head)}\\n`,
      ),
    );
    const { system, errors } = fakeSystem();
    assert.equal(main(["plan", clone], system), 1);
    assert.equal(
      errors(),
      `${clone} lacks commit ${short(ids.head)}, the head of pull request #122 from query, so its origin/query is stale. Run git fetch origin there, then plan again.\n`,
    );
    git(
      clone,
      "fetch",
      "--quiet",
      `file://${remote}`,
      "query:refs/remotes/origin/query",
    );
    const fetched = fakeSystem();
    assert.equal(main(["plan", clone], fetched.system), 0);
    assert.match(fetched.output(), /0\.4\.2 -> 0\.5\.0 \(minor\)/);
  });
});
