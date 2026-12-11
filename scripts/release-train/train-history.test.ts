import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  commit,
  commits,
  fakeSystem,
  git,
  interfaceDatabase,
  manifest,
  mongodb,
  pulls,
  repository,
  short,
  tip,
} from "./fixtures.ts";
import { main } from "./train.ts";
import { type Stack, cycle } from "./helpers/revert-cycle.ts";

describe("plan reverted pull requests", () => {
  test("counts neither a squashed pull request nor the one that reverts it, in the level or the notes", () => {
    const both = (name: string) => (squash: string) =>
      `This reverts commit ${squash}.\nReverts AntelopeJS/${name}#1093`;
    const runs: [
      string,
      (squash: string) => string,
      boolean,
      string[],
      Stack,
    ][] = [
      [
        "revert-both",
        both("revert-both"),
        true,
        ["fix(builder): close the cursor"],
        "none",
      ],
      [
        "revert-pull",
        () => "Reverts AntelopeJS/revert-pull#1093",
        false,
        ["fix(builder): close the cursor (#1094)"],
        "none",
      ],
      [
        "revert-stacked",
        both("revert-stacked"),
        true,
        ["fix(builder): close the cursor"],
        "fix-on-removal",
      ],
      [
        "revert-under",
        both("revert-under"),
        true,
        ["fix(builder): close the cursor"],
        "removal-on-fix",
      ],
      [
        "revert-grown",
        both("revert-grown"),
        true,
        ["fix(builder): close the cursor", "feat(builder): add paging"],
        "removal-on-grown-fix",
      ],
    ];
    for (const [name, reverts, listed, notes, stack] of runs) {
      const reverted = cycle(name, reverts, listed, stack);
      const { system, output } = fakeSystem();
      assert.equal(main(["plan", reverted], system), 0);
      assert.equal(
        output(),
        [
          "Release plan from main, 1 package: 1 to release",
          "",
          `1. @antelopejs/${name} 0.5.2 -> 0.5.3 (patch)  AntelopeJS/${name}@${short(tip(reverted))}`,
          ...notes.map((note) => `     ${note}`),
          "",
        ].join("\n"),
        name,
      );
    }
  });
});

describe("plan squash titles and task pull requests after a revert", () => {
  test("a squash commit titled with the ! of a reverted commit of its branch releases at the level of the commits left", () => {
    const squashed = (name: string, extra: string | null) =>
      repository(name, (path) => {
        commit(path, "feat: first", {
          "package.json": manifest(name, "0.5.1"),
          "src/rows.ts": "export const rows = 1;\n",
        });
        git(path, "tag", "v0.5.1");
        git(path, "checkout", "--quiet", "-b", "builder");
        commit(path, "fix(builder): close the cursor (#1094)", {
          "src/cursor.ts": "export {};\n",
        });
        const removal = commit(
          path,
          "refactor(builder)!: remove the sample rows (#1093)",
          { "src/rows.ts": "export {};\n" },
        );
        commit(
          path,
          `refactor(builder): restore the sample rows (#1098)\n\nThis reverts commit ${removal}.\nReverts AntelopeJS/${name}#1093`,
          { "src/rows.ts": "export const rows = 1;\n" },
        );
        if (extra !== null)
          commit(path, extra, { "src/api.ts": "export {};\n" });
        const head = git(path, "rev-parse", "HEAD");
        git(path, "checkout", "--quiet", "main");
        commit(path, "fix(io): retry the reads (#1100)", {
          "src/io.ts": "export {};\n",
        });
        git(path, "merge", "--quiet", "--squash", "builder");
        const squash = commit(
          path,
          `feat!: rework the builder (#1114)\n\n- fix(builder): close the cursor (#1094)\n- refactor(builder)!: remove the sample rows (#1093)\n- refactor(builder): restore the sample rows (#1098)`,
          {},
        );
        pulls[`AntelopeJS/${name}`] = [
          {
            number: 1114,
            mergeCommit: { oid: squash },
            headRefOid: head,
            headRefName: "builder",
          },
        ];
      });
    const level = (repo: string): string => {
      const { system, output } = fakeSystem();
      assert.equal(main(["plan", repo], system), 0);
      return /\((minor|patch)\)/.exec(output())?.[1] ?? output();
    };
    assert.equal(level(squashed("squashed-reverted", null)), "patch");
    assert.equal(
      level(
        squashed(
          "squashed-breaking",
          "feat(api)!: rename read to fetch (#1101)",
        ),
      ),
      "minor",
    );
  });
  test("a task pull request branched after a reverted pair keeps the level of its title", () => {
    const titled = repository("titled-after-revert", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("titled-after-revert", "0.5.1"),
      });
      git(path, "tag", "v0.5.1");
      const removal = commit(path, "refactor!: remove the rows (#1)", {
        "src/rows.ts": "export {};\n",
      });
      commit(
        path,
        `revert: restore the rows (#2)\n\nThis reverts commit ${removal}.`,
        { "src/rows.ts": "export const rows = 1;\n" },
      );
      git(path, "checkout", "--quiet", "-b", "task");
      const head = commit(path, "wip", { "src/api.ts": "export {};\n" });
      git(path, "checkout", "--quiet", "main");
      git(path, "merge", "--quiet", "--squash", "task");
      const squash = commit(path, "feat(api)!: rename read to fetch (#3)", {});
      pulls["AntelopeJS/titled-after-revert"] = [
        { number: 3, mergeCommit: { oid: squash }, headRefOid: head },
      ];
    });
    const { system, output } = fakeSystem();
    assert.equal(main(["plan", titled], system), 0);
    assert.match(output(), /0\.5\.1 -> 0\.6\.0 \(minor\)/);
  });
});

describe("plan task levels and pins", () => {
  test("a task pull request keeps its title's level over a reverted pair of a lower level in its own or a stacked branch", () => {
    const titled = (name: string, stacked: boolean) =>
      repository(name, (path) => {
        commit(path, "feat: first", {
          "package.json": manifest(name, "0.5.1"),
        });
        git(path, "tag", "v0.5.1");
        git(path, "checkout", "--quiet", "-b", "a");
        const tried = commit(path, "fix: try", {
          "src/a.ts": "export const a = 1;\n",
        });
        commit(path, `revert: drop the try\n\nThis reverts commit ${tried}.`, {
          "src/a.ts": "export {};\n",
        });
        const a = commit(path, "fix: real", { "src/real.ts": "export {};\n" });
        if (stacked) {
          git(path, "checkout", "--quiet", "main");
          git(path, "merge", "--quiet", "--squash", "a");
          const squashA = commit(path, "fix: a (#1)", {});
          git(path, "checkout", "--quiet", "-b", "b", a);
          const b = commit(path, "wip", { "src/api.ts": "export {};\n" });
          git(path, "checkout", "--quiet", "main");
          git(path, "merge", "--quiet", "--squash", "b");
          const squashB = commit(
            path,
            "feat(api)!: rename read to fetch (#2)",
            {},
          );
          pulls[`AntelopeJS/${name}`] = [
            { number: 2, mergeCommit: { oid: squashB }, headRefOid: b },
            { number: 1, mergeCommit: { oid: squashA }, headRefOid: a },
          ];
        } else {
          const head = commit(path, "wip", { "src/api.ts": "export {};\n" });
          git(path, "checkout", "--quiet", "main");
          git(path, "merge", "--quiet", "--squash", "a");
          const squash = commit(
            path,
            "feat(api)!: rename read to fetch (#3)",
            {},
          );
          pulls[`AntelopeJS/${name}`] = [
            { number: 3, mergeCommit: { oid: squash }, headRefOid: head },
          ];
        }
      });
    for (const [name, stacked] of [
      ["titled-own-pair", false],
      ["titled-stacked-pair", true],
    ] as const) {
      const { system, output } = fakeSystem();
      assert.equal(main(["plan", titled(name, stacked)], system), 0);
      assert.match(output(), /0\.5\.1 -> 0\.6\.0 \(minor\)/, name);
    }
  });
  test("moves a pin only when the main of its dependency holds the preview's commit, itself or through a merged pull request's head", () => {
    const pinning = repository("pinning", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("pinning", "0.1.0"),
      });
      git(path, "tag", "v0.1.0");
      commit(path, "chore: pin the mongodb previews", {
        "package.json": manifest("pinning", "0.1.0", {
          dependencies: {
            "@antelopejs/mongodb": `1.8.7-next.41.g${short(commits.later)}`,
          },
          peerDependencies: { "@antelopejs/mongodb": "1.8.7-next.9.gabc1234" },
          optionalDependencies: {
            "@antelopejs/mongodb": `1.8.7-next.40.g${short(commits.feed)}`,
          },
        }),
      });
    });
    const { system, output } = fakeSystem();
    assert.equal(
      main(["plan", interfaceDatabase, mongodb, pinning], system),
      0,
    );
    assert.deepEqual(
      output()
        .split("\n")
        .filter((line) => line.startsWith("     depends on")),
      [
        `     depends on preview @antelopejs/mongodb@1.8.7-next.41.g${short(commits.later)}, whose main does not contain commit ${short(commits.later)}`,
        "     depends on preview @antelopejs/mongodb@1.8.7-next.9.gabc1234, whose main does not contain commit abc1234",
      ],
    );
    const down = fakeSystem({}, { down: true });
    assert.equal(
      main(["plan", interfaceDatabase, mongodb, pinning], down.system),
      1,
    );
    assert.match(
      down.errors(),
      /^gh pr list --repo AntelopeJS\/interface-database --base main failed/,
    );
  });
});
