import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  commit,
  fakeSystem,
  git,
  manifest,
  mongodb,
  pulls,
  repository,
  short,
  tip,
} from "./fixtures.ts";
import { main } from "./train.ts";

describe("plan nested packages and refs", () => {
  test("a package's commits leave out the listed packages nested in its directory", () => {
    const workspace = repository("workspace", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("workspace", "1.0.0"),
        "packages/inner/package.json": manifest("inner", "0.2.0"),
        "packages/inner/.release-it.json": {
          git: { tagName: "inner-v${version}" },
        },
      });
      git(path, "tag", "v1.0.0");
      git(path, "tag", "inner-v0.2.0");
      commit(path, "fix(inner): trim the input", {
        "packages/inner/index.ts": "export {};\n",
      });
    });
    const { system, output } = fakeSystem();
    assert.equal(
      main(["plan", workspace, `${workspace}:packages/inner`], system),
      0,
    );
    assert.equal(
      output(),
      [
        "Release plan from main, 1 package: 1 to release",
        "",
        `1. @antelopejs/inner 0.2.0 -> 0.2.1 (patch)  AntelopeJS/workspace:packages/inner@${short(tip(workspace))}`,
        "     fix(inner): trim the input",
        "Unchanged: @antelopejs/workspace",
        "",
      ].join("\n"),
    );
  });

  test("plan and go refuse --ref, read nothing and dispatch nothing", () => {
    for (const action of ["plan", "go"]) {
      const { system, calls, output, errors } = fakeSystem();
      assert.equal(main([action, "--ref", "next", mongodb], system), 1, action);
      assert.equal(
        errors(),
        `The release train reads only the default branch, so ${action} takes no --ref.\n`,
        action,
      );
      assert.equal(output(), "", action);
      assert.deepEqual(calls, [], action);
    }
  });
});

describe("plan the tasks of a cycle", () => {
  test("lists the tasks of the cycle from the heads of the pull requests merged since the stable tag", () => {
    const promoted = repository("promoted", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("promoted", "0.3.0"),
      });
      git(path, "tag", "v0.3.0");
      git(path, "checkout", "--quiet", "-b", "query");
      const earlier = commit(
        path,
        "feat(query): hand over rows in batches (#11)",
        { "src/batch.ts": "export {};\n" },
        "Alice",
      );
      git(path, "checkout", "--quiet", "main");
      const earlierSquash = commit(
        path,
        "feat(query): hand over rows in batches (#12)",
        { "src/batch.ts": "export {};\n" },
      );
      commit(
        path,
        "chore(release): v0.3.1",
        { "package.json": manifest("promoted", "0.3.1") },
        "github-actions[bot]",
      );
      git(path, "tag", "v0.3.1");
      git(path, "checkout", "--quiet", "query");
      git(
        path,
        "merge",
        "--quiet",
        "--no-ff",
        "-m",
        "Merge main into query",
        "main",
      );
      commit(
        path,
        "fix(cursor): close the cursor on error (#13)",
        { "src/cursor.ts": "export {};\n" },
        "Bob",
      );
      commit(
        path,
        "chore: tidy the scripts (#14)",
        { "src/scripts.ts": "export {};\n" },
        "Bob",
      );
      const head = commit(
        path,
        "feat(api)!: rename read to fetch (#15)",
        { "src/api.ts": "export {};\n" },
        "Alice",
      );
      git(path, "checkout", "--quiet", "main");
      git(path, "merge", "--quiet", "--squash", "query");
      const squash = commit(path, "fix: tidy the query api (#16)", {});
      const hotfix = commit(
        path,
        "fix(io): retry the reads (#17)",
        { "src/io.ts": "export {};\n" },
        "Carol",
      );
      pulls["AntelopeJS/promoted"] = [
        {
          number: 12,
          mergeCommit: { oid: earlierSquash },
          headRefOid: earlier,
        },
        { number: 16, mergeCommit: { oid: squash }, headRefOid: head },
        {
          number: 17,
          mergeCommit: { oid: hotfix },
          headRefOid: "f".repeat(40),
        },
      ];
    });
    const planned = fakeSystem();
    assert.equal(main(["plan", promoted], planned.system), 0);
    assert.equal(
      planned.output(),
      [
        "Release plan from main, 1 package: 1 to release",
        "",
        `1. @antelopejs/promoted 0.3.1 -> 0.4.0 (minor)  AntelopeJS/promoted@${short(tip(promoted))}`,
        "     fix(io): retry the reads (#17)",
        "     feat(api)!: rename read to fetch (#15)",
        "     fix(cursor): close the cursor on error (#13)",
        "",
      ].join("\n"),
    );
    const offline = fakeSystem({}, { down: true });
    assert.equal(main(["plan", promoted], offline.system), 1);
    assert.equal(
      offline.errors(),
      "gh pr list --repo AntelopeJS/promoted --base main failed, so the plan cannot read the commits of the cycle.\n",
    );
  });
});

describe("plan merge commits", () => {
  test("a pull request merged into main with a merge commit releases at the level of the merge commit's title", () => {
    const name = "main-merged";
    const path = repository(name, (path) => {
      commit(path, "feat: first", {
        "package.json": manifest(name, "1.0.0"),
        "a.txt": "a\n",
        "b.txt": "b\n",
      });
      git(path, "tag", "v1.0.0");
      git(path, "checkout", "--quiet", "-b", "topic");
      const head = commit(path, "wip", { "a.txt": "a2\n" });
      git(path, "checkout", "--quiet", "main");
      commit(path, "ci: touch b", { "b.txt": "b2\n" });
      git(
        path,
        "merge",
        "--quiet",
        "--no-ff",
        "-m",
        "fix: close the feed (#4)",
        "topic",
      );
      pulls[`AntelopeJS/${name}`] = [
        { number: 4, mergeCommit: { oid: tip(path) }, headRefOid: head },
      ];
    });
    const { system, output } = fakeSystem();
    assert.equal(main(["plan", path], system), 0);
    assert.match(
      output(),
      /^1\. @antelopejs\/main-merged 1\.0\.0 -> 1\.0\.1 \(patch\) /m,
    );
  });
});

describe("plan sibling manifests", () => {
  test("a sibling whose package.json at the stable tag is no JSON or holds no semver version blocks no plan", () => {
    for (const [name, broken] of [
      ["unparsed", "{ not json\n"],
      ["unversioned", manifest("unversioned-sibling", "0.10")],
    ] as const) {
      const workspace = repository(`workspace-${name}-sibling`, (path) => {
        commit(path, "feat: first", {
          "package.json": { name: `workspace-${name}-sibling`, private: true },
          "packages/a/package.json": broken,
          "packages/a/.release-it.json": { git: { tagName: "a-v${version}" } },
          "packages/b/package.json": manifest(`${name}-dependent`, "0.12.1", {
            dependencies: { [`@antelopejs/${name}-sibling`]: "workspace:^" },
          }),
          "packages/b/.release-it.json": { git: { tagName: "b-v${version}" } },
        });
        git(path, "tag", "b-v0.12.1");
        commit(path, "fix(a): repair the manifest", {
          "packages/a/package.json": manifest(`${name}-sibling`, "0.10.0"),
        });
        git(path, "tag", "a-v0.10.0");
        commit(path, "fix(b): patch", {
          "packages/b/index.ts": "export {};\n",
        });
      });
      const { system, output, errors } = fakeSystem();
      assert.equal(main(["plan", workspace], system), 0, errors());
      assert.ok(
        output().includes(
          `1. @antelopejs/${name}-dependent 0.12.1 -> 0.12.2 (patch)`,
        ),
        output(),
      );
    }
  });

  test("a sibling whose package.json at the stable tag git cannot read stops the plan", () => {
    const workspace = repository("workspace-unread-sibling", (path) => {
      commit(path, "feat: first", {
        "package.json": { name: "workspace-unread-sibling", private: true },
        "packages/a/package.json": manifest("unread-a", "0.1.0"),
        "packages/a/.release-it.json": { git: { tagName: "a-v${version}" } },
        "packages/b/package.json": manifest("unread-b", "0.1.0", {
          dependencies: { "@antelopejs/unread-a": "workspace:^" },
        }),
        "packages/b/.release-it.json": { git: { tagName: "b-v${version}" } },
      });
      git(path, "tag", "b-v0.1.0");
      commit(path, "feat(a): add paging", {
        "packages/a/package.json": manifest("unread-a", "0.2.0"),
      });
      git(path, "tag", "a-v0.2.0");
    });
    const { system, output, errors } = fakeSystem();
    const offline: typeof system = {
      ...system,
      run: (command, args) =>
        args.includes("refs/tags/b-v0.1.0:packages/a/package.json")
          ? { status: 128, stdout: "", stderr: "fatal: could not fetch\n" }
          : system.run(command, args),
    };
    assert.equal(main(["plan", workspace], system), 0, errors());
    assert.match(output(), /unread-b 0\.1\.0 -> 0\.1\.1 \(patch\)/);
    assert.equal(main(["plan", workspace], offline), 1);
    assert.match(errors(), /fatal: could not fetch/);
  });

  test("a sibling whose package.json at the stable tag names no version blocks no plan", () => {
    const workspace = repository("workspace-unversioned", (path) => {
      commit(path, "feat: first", {
        "package.json": { name: "workspace-unversioned", private: true },
        "packages/a/package.json": {
          name: "@antelopejs/unversioned-a",
          private: true,
        },
        "packages/a/.release-it.json": { git: { tagName: "a-v${version}" } },
        "packages/b/package.json": manifest("unversioned-b", "0.12.1"),
        "packages/b/.release-it.json": { git: { tagName: "b-v${version}" } },
      });
      git(path, "tag", "b-v0.12.1");
      commit(path, "feat(a): first release", {
        "packages/a/package.json": manifest("unversioned-a", "0.1.0"),
      });
      git(path, "tag", "a-v0.1.0");
      commit(path, "fix(b): patch", { "packages/b/index.ts": "export {};\n" });
    });
    const { system, output, errors } = fakeSystem();
    assert.equal(main(["plan", workspace], system), 0, errors());
    assert.equal(
      output(),
      [
        "Release plan from main, 1 package: 1 to release",
        "",
        `1. @antelopejs/unversioned-b 0.12.1 -> 0.12.2 (patch)  AntelopeJS/workspace-unversioned:packages/b@${short(tip(workspace))}`,
        "     fix(b): patch",
        "Unchanged: @antelopejs/unversioned-a",
        "",
      ].join("\n"),
    );
  });
});
