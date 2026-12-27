import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  commit,
  dispatches,
  fakeSystem,
  git,
  interfaceDatabase,
  manifest,
  mongodb,
  repository,
  tip,
} from "./fixtures.ts";
import { parseObject } from "./json.ts";
import { main } from "./train.ts";
import { readText } from "./helpers/read.ts";

describe("go waits for npm", () => {
  test("waits until npm serves a release before it dispatches the release that depends on it, with the stable range of that release", () => {
    const { system, calls } = fakeSystem(
      {},
      { lag: { "@antelopejs/interface-database@0.5.0": 3 } },
    );
    assert.equal(main(["go", mongodb, interfaceDatabase], system), 0);
    const steps = calls
      .filter((args) => args[0] === "view" || args[0] === "workflow")
      .map((args) =>
        args[0] === "view"
          ? `view ${args[1]}`
          : `dispatch ${args[4]} ${args.find((arg) => arg.startsWith("dependency-ranges="))}`,
      );
    assert.deepEqual(steps, [
      "dispatch AntelopeJS/interface-database dependency-ranges={}",
      ...Array.from({ length: 4 }, () => "view @antelopejs/interface-database"),
      'dispatch AntelopeJS/mongodb dependency-ranges={"@antelopejs/interface-database":">=0.5.0 <0.6.0"}',
      "view @antelopejs/mongodb",
    ]);
  });

  test("waits for npm to show the release as latest even when nothing depends on it", () => {
    const { system, calls, output } = fakeSystem(
      {},
      { lag: { "@antelopejs/interface-database@0.5.0": 2 } },
    );
    assert.equal(main(["go", interfaceDatabase], system), 0);
    assert.equal(
      calls.filter(
        (args) => args[0] === "view" && args[2] === "dist-tags.latest",
      ).length,
      3,
    );
    assert.match(
      output(),
      /\npublished @antelopejs\/interface-database 0\.5\.0 /,
    );
  });

  test("stops when npm does not show a release as latest within 10 minutes, before it prints published", () => {
    const { system, calls, errors, output } = fakeSystem(
      {},
      { lag: { "@antelopejs/interface-database@0.5.0": 40 } },
    );
    assert.equal(main(["go", interfaceDatabase, mongodb], system), 1);
    assert.equal(calls.filter((args) => args[0] === "view").length, 40);
    assert.doesNotMatch(output(), /published @antelopejs/);
    assert.deepEqual(
      dispatches(calls).map(([repo]) => repo),
      ["AntelopeJS/interface-database"],
    );
    assert.equal(
      errors(),
      [
        "npm does not show @antelopejs/interface-database 0.5.0 as @antelopejs/interface-database latest within 10 minutes of its release.",
        "Published: @antelopejs/interface-database 0.5.0.",
        "Not published: @antelopejs/mongodb 1.8.7.",
        "Run go again once npm view @antelopejs/interface-database dist-tags.latest prints 0.5.0.",
        "",
      ].join("\n"),
    );
  });
});

describe("go workspaces", () => {
  test("releases every listed package of a repository, each from the head the release before it left", () => {
    const workspace = repository("go-workspace", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("go-root", "1.0.0", {
          dependencies: { "@antelopejs/go-inner": "workspace:^" },
        }),
        "packages/inner/package.json": manifest("go-inner", "0.2.0"),
        "packages/inner/.release-it.json": {
          git: { tagName: "inner-v${version}" },
        },
      });
      git(path, "tag", "v1.0.0");
      git(path, "tag", "inner-v0.2.0");
      commit(path, "fix(inner): trim the input", {
        "packages/inner/index.ts": "export {};\n",
      });
      commit(path, "fix: log the start", { "index.ts": "export {};\n" });
    });
    const stale = fakeSystem();
    assert.equal(
      main(["go", workspace, `${workspace}:packages/inner`], stale.system),
      1,
    );
    assert.deepEqual(
      dispatches(stale.calls).map((args) => args.at(-1)),
      ["package-directory=packages/inner"],
    );
    assert.equal(
      stale.errors(),
      [
        "AntelopeJS/go-workspace did not move after the release of @antelopejs/go-inner 0.2.1. Fetch its checkout, then run go again.",
        "Published: @antelopejs/go-inner 0.2.1.",
        "Not published: @antelopejs/go-root 1.0.1.",
        "",
      ].join("\n"),
    );

    const released = fakeSystem(
      {},
      {
        dispatched: (_repo, fields) => {
          const directory = fields["package-directory"] ?? ".";
          const prefix = directory === "." ? "" : `${directory}/`;
          commit(workspace, "fix(deps): depend on the stable @antelopejs/x", {
            "pnpm-lock.yaml": `${fields["release-version"]}\n`,
          });
          const bumped = {
            ...parseObject(readText(join(workspace, `${prefix}package.json`))),
            version: fields["release-version"],
          };
          commit(workspace, `chore(release): v${fields["release-version"]}`, {
            [`${prefix}CHANGELOG.md`]: `${fields["release-version"]}\n`,
            [`${prefix}package.json`]: bumped,
          });
          git(
            workspace,
            "tag",
            `${directory === "." ? "v" : "inner-v"}${fields["release-version"]}`,
          );
          git(workspace, "update-ref", "refs/remotes/origin/main", "HEAD");
        },
      },
    );
    const before = tip(workspace);
    assert.equal(
      main(["go", workspace, `${workspace}:packages/inner`], released.system),
      0,
      released.errors(),
    );
    assert.deepEqual(dispatches(released.calls), [
      [
        "AntelopeJS/go-workspace",
        "release-version=0.2.1",
        `release-commit=${before}`,
        "dependency-ranges={}",
        "package-directory=packages/inner",
      ],
      [
        "AntelopeJS/go-workspace",
        "release-version=1.0.1",
        `release-commit=${git(workspace, "rev-parse", "inner-v0.2.1")}`,
        "dependency-ranges={}",
      ],
    ]);
    assert.match(
      released.output(),
      /\nPublished: @antelopejs\/go-inner 0\.2\.1, @antelopejs\/go-root 1\.0\.1\.\n$/,
    );
  });
});

describe("go workspace pins", () => {
  test("stops when the version a workspace sibling packs to moved since the plan", () => {
    const workspace = repository("go-siblings", (path) => {
      commit(path, "feat: first", {
        "package.json": { name: "go-siblings", private: true },
        "packages/a/package.json": manifest("go-a", "1.0.0"),
        "packages/a/.release-it.json": { git: { tagName: "a-v${version}" } },
        "packages/c/package.json": manifest("go-c", "1.0.0"),
        "packages/c/.release-it.json": { git: { tagName: "c-v${version}" } },
        "packages/b/package.json": manifest("go-b", "1.0.0", {
          dependencies: {
            "@antelopejs/go-a": "workspace:^",
            "@antelopejs/go-c": "workspace:^",
          },
        }),
        "packages/b/.release-it.json": { git: { tagName: "b-v${version}" } },
      });
      for (const name of ["a", "b", "c"]) git(path, "tag", `${name}-v1.0.0`);
      commit(path, "fix(c): trim the input", {
        "packages/c/index.ts": "export {};\n",
      });
      commit(path, "fix(b): log the start", {
        "packages/b/index.ts": "export {};\n",
      });
    });
    const { system, errors } = fakeSystem(
      {},
      {
        dispatched: () => {
          commit(workspace, "chore(release): c v1.0.1", {
            "packages/c/package.json": manifest("go-c", "1.0.1"),
          });
          git(workspace, "tag", "c-v1.0.1");
          commit(workspace, "chore(release): a v1.1.0", {
            "packages/a/package.json": manifest("go-a", "1.1.0"),
          });
          git(workspace, "tag", "a-v1.1.0");
          git(workspace, "update-ref", "refs/remotes/origin/main", "HEAD");
        },
      },
    );
    assert.equal(main(["go", workspace], system), 1);
    assert.equal(
      errors(),
      [
        "The plan changed after the release of @antelopejs/go-c 1.0.1. Read it with plan, then run go again.",
        "Published: @antelopejs/go-c 1.0.1.",
        "Not published: @antelopejs/go-b 1.0.1.",
        "",
      ].join("\n"),
    );
  });
});

describe("go shared pins", () => {
  test("goes on after a run that also moved the preview pin a sibling shares", () => {
    let pinned = "";
    const dependency = repository("shared-dep", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("shared-dep", "1.2.0"),
      });
      git(path, "tag", "v1.2.0");
      pinned = commit(path, "fix: trim the input", {
        "index.ts": "export {};\n",
      });
    });
    const files = (spec: string, versions: Record<string, string>) =>
      Object.fromEntries(
        ["a", "b"].map((name) => [
          `packages/${name}/package.json`,
          manifest(`shared-${name}`, versions[name] ?? "1.0.0", {
            dependencies: { "@antelopejs/shared-dep": spec },
          }),
        ]),
      );
    const workspace = repository("shared-pins", (path) => {
      commit(path, "feat: first", {
        "package.json": { name: "shared-pins", private: true },
        "packages/a/.release-it.json": { git: { tagName: "a-v${version}" } },
        "packages/b/.release-it.json": { git: { tagName: "b-v${version}" } },
        ...files("^1.2.0", {}),
      });
      for (const name of ["a", "b"]) git(path, "tag", `${name}-v1.0.0`);
      commit(
        path,
        "fix: use the trimmed input",
        files(`1.2.1-next.2.g${pinned.slice(0, 7)}`, {}),
      );
    });
    const versions: Record<string, string> = {};
    const { system, output, errors } = fakeSystem(
      {},
      {
        dispatched: (repo, fields) => {
          if (repo !== "AntelopeJS/shared-pins") {
            commit(dependency, "chore(release): v1.2.1", {
              "package.json": manifest("shared-dep", "1.2.1"),
            });
            git(dependency, "tag", "v1.2.1");
            git(dependency, "update-ref", "refs/remotes/origin/main", "HEAD");
            return;
          }
          const name = (fields["package-directory"] ?? "").slice(-1);
          const version = fields["release-version"] ?? "";
          versions[name] = version;
          commit(
            workspace,
            `chore(release): ${name} v${version}`,
            files(">=1.2.1 <1.3.0", versions),
          );
          git(workspace, "tag", `${name}-v${version}`);
          git(workspace, "update-ref", "refs/remotes/origin/main", "HEAD");
        },
      },
    );
    assert.equal(main(["go", dependency, workspace], system), 0, errors());
    assert.ok(
      output().endsWith(
        "Published: @antelopejs/shared-dep 1.2.1, @antelopejs/shared-a 1.0.1, @antelopejs/shared-b 1.0.1.\n",
      ),
      output(),
    );
  });
});

describe("go re-plans", () => {
  test("releases a tooling-only dependent after the sibling whose release moved its workspace range out of the published one", () => {
    const workspace = repository("go-moves", (path) => {
      commit(path, "feat: first", {
        "package.json": { name: "go-moves", private: true },
        "packages/a/package.json": manifest("moves-a", "0.10.0"),
        "packages/a/.release-it.json": { git: { tagName: "a-v${version}" } },
        "packages/b/package.json": manifest("moves-b", "0.12.1", {
          dependencies: { "@antelopejs/moves-a": "workspace:^" },
        }),
        "packages/b/.release-it.json": { git: { tagName: "b-v${version}" } },
      });
      git(path, "tag", "a-v0.10.0");
      git(path, "tag", "b-v0.12.1");
      commit(path, "feat(a)!: rename the plans", {
        "packages/a/index.ts": "export {};\n",
      });
      commit(path, "build(b): move to 0.8", {
        "packages/b/tsconfig.json": "{}\n",
      });
    });
    const { system, calls, errors, output } = fakeSystem(
      {},
      {
        dispatched: (_repo, fields) => {
          const directory = fields["package-directory"] ?? "";
          const name = directory === "packages/a" ? "a" : "b";
          const file = `${directory}/package.json`;
          const bumped = {
            ...parseObject(readText(join(workspace, file))),
            version: fields["release-version"],
          };
          commit(
            workspace,
            `chore(release): ${name} v${fields["release-version"]}`,
            { [file]: bumped },
          );
          git(workspace, "tag", `${name}-v${fields["release-version"]}`);
          git(workspace, "update-ref", "refs/remotes/origin/main", "HEAD");
        },
      },
    );
    assert.equal(main(["go", workspace], system), 0, errors());
    assert.deepEqual(
      dispatches(calls).map((fields) =>
        fields.filter(
          (field) =>
            field.startsWith("release-version=") ||
            field.startsWith("package-directory="),
        ),
      ),
      [
        ["release-version=0.11.0", "package-directory=packages/a"],
        ["release-version=0.12.2", "package-directory=packages/b"],
      ],
    );
    assert.ok(
      output().includes(
        "     moves dependencies @antelopejs/moves-a ^0.10.0 -> ^0.11.0\n",
      ),
      output(),
    );
    assert.ok(
      output().endsWith(
        "Published: @antelopejs/moves-a 0.11.0, @antelopejs/moves-b 0.12.2.\n",
      ),
      output(),
    );
  });

  test("a re-plan that fails still says what was published and what was not", () => {
    const workspace = repository("go-replan", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("replan-root", "1.0.0", {
          dependencies: { "@antelopejs/replan-inner": "workspace:^" },
        }),
        "packages/inner/package.json": manifest("replan-inner", "0.2.0"),
        "packages/inner/.release-it.json": {
          git: { tagName: "inner-v${version}" },
        },
      });
      git(path, "tag", "v1.0.0");
      git(path, "tag", "inner-v0.2.0");
      commit(path, "fix(inner): trim the input", {
        "packages/inner/index.ts": "export {};\n",
      });
      commit(path, "fix: log the start", { "index.ts": "export {};\n" });
    });
    const fakes = {
      pullsDown: false,
      dispatched: () => {
        commit(workspace, "chore(release): v0.2.1", {
          "packages/inner/CHANGELOG.md": "x\n",
        });
        git(workspace, "tag", "inner-v0.2.1");
        git(workspace, "update-ref", "refs/remotes/origin/main", "HEAD");
        fakes.pullsDown = true;
      },
    };
    const { system, errors } = fakeSystem({}, fakes);
    assert.equal(
      main(["go", workspace, `${workspace}:packages/inner`], system),
      1,
    );
    assert.equal(
      errors(),
      [
        "The plan could not be read again after the release of @antelopejs/replan-inner 0.2.1: gh pr list --repo AntelopeJS/go-replan --base main failed, so the plan cannot read the commits of the cycle.",
        "Published: @antelopejs/replan-inner 0.2.1.",
        "Not published: @antelopejs/replan-root 1.0.1.",
        "",
      ].join("\n"),
    );
  });
});
