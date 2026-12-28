import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  commit,
  dms,
  fakeSystem,
  git,
  manifest,
  repository,
  short,
  tip,
} from "./fixtures.ts";
import { main } from "./train.ts";

describe("plan workspace roots", () => {
  test("reads a workspace root that is no package through each released package under it, in dependency order", () => {
    const workspace = repository("workspace-root", (path) => {
      commit(path, "feat: first", {
        "package.json": { name: "workspace-root", private: true },
        "packages/interface-x/package.json": manifest("interface-x", "0.10.0"),
        "packages/interface-x/.release-it.json": {
          git: { tagName: "interface-v${version}" },
        },
        "packages/x/package.json": manifest("x", "0.12.1", {
          dependencies: { "@antelopejs/interface-x": "workspace:^" },
        }),
        "packages/x/.release-it.json": {},
        "packages/x/frontend-vue/package.json": {
          name: "frontend",
          private: true,
        },
        "packages/é/package.json": manifest("accent", "0.1.0"),
        "packages/é/.release-it.json": {
          git: { tagName: "accent-v${version}" },
        },
      });
      git(path, "tag", "interface-v0.10.0");
      git(path, "tag", "v0.12.1");
      git(path, "tag", "accent-v0.1.0");
      commit(path, "fix(x): close the feed", {
        "packages/x/index.ts": "export {};\n",
      });
      commit(path, "feat(interface)!: rename the plans", {
        "packages/interface-x/index.ts": "export {};\n",
      });
    });
    const planned = fakeSystem();
    assert.equal(
      main(["plan", workspace], planned.system),
      0,
      planned.errors(),
    );
    assert.equal(
      planned.output(),
      [
        "Release plan from main, 2 packages: 2 to release",
        "",
        `1. @antelopejs/interface-x 0.10.0 -> 0.11.0 (minor)  AntelopeJS/workspace-root:packages/interface-x@${short(tip(workspace))}`,
        "     feat(interface)!: rename the plans",
        `2. @antelopejs/x 0.12.1 -> 0.12.2 (patch)  AntelopeJS/workspace-root:packages/x@${short(tip(workspace))}`,
        "     fix(x): close the feed",
        "     @antelopejs/interface-x workspace:^ -> ^0.11.0",
        "Unchanged: @antelopejs/accent",
        "",
      ].join("\n"),
    );
    const bare = repository("workspace-empty", (path) => {
      commit(path, "feat: first", {
        "package.json": { name: "workspace-empty", private: true },
      });
    });
    const stopped = fakeSystem();
    assert.equal(main(["plan", bare], stopped.system), 1);
    assert.equal(
      stopped.errors(),
      "AntelopeJS/workspace-empty:package.json has no name or version.\n",
    );
  });

  test("reads a private workspace root that has a name and a version through the released package under it", () => {
    const workspace = repository("workspace-versioned", (path) => {
      commit(path, "feat: first", {
        "package.json": {
          name: "workspace-versioned",
          version: "0.11.2",
          private: true,
        },
        "packages/skills/package.json": manifest("skills", "0.11.2"),
        "packages/skills/.release-it.json": {
          git: { tagName: "skills-v${version}" },
        },
      });
      git(path, "tag", "skills-v0.11.2");
      commit(path, "fix(skills): read the tag", {
        "packages/skills/index.ts": "export {};\n",
      });
    });
    const planned = fakeSystem();
    assert.equal(
      main(["plan", workspace], planned.system),
      0,
      planned.errors(),
    );
    assert.equal(
      planned.output(),
      [
        "Release plan from main, 1 package: 1 to release",
        "",
        `1. @antelopejs/skills 0.11.2 -> 0.11.3 (patch)  AntelopeJS/workspace-versioned:packages/skills@${short(tip(workspace))}`,
        "     fix(skills): read the tag",
        "",
      ].join("\n"),
    );
  });
});

describe("plan checkouts of a repository", () => {
  test("a release tag deleted on GitHub leaves the clone of the train too", () => {
    const remote = repository("deleted-tag", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("deleted-tag", "1.0.0"),
      });
      git(path, "tag", "v1.0.0");
      commit(path, "fix: close the socket", {
        "src/socket.ts": "export {};\n",
        "package.json": manifest("deleted-tag", "1.0.1"),
      });
      git(path, "tag", "v1.0.1");
    });
    const { system, output, errors } = fakeSystem();
    const local: typeof system = {
      ...system,
      run: (command, args) =>
        system.run(
          command,
          args.map((arg) =>
            arg === "https://github.com/AntelopeJS/deleted-tag.git"
              ? `file://${remote}`
              : arg,
          ),
        ),
    };
    const plan = () => main(["plan", "AntelopeJS/deleted-tag"], local);
    assert.equal(plan(), 0, errors());
    assert.match(output(), /^Unchanged: @antelopejs\/deleted-tag$/m);
    git(remote, "tag", "--delete", "v1.0.1");
    assert.equal(plan(), 0, errors());
    assert.match(output(), /deleted-tag 1\.0\.0 -> 1\.0\.1 \(patch\)/);
  });

  test("a path to a folder inside a checkout stops the plan and names the form to use", () => {
    const { system, output, errors } = fakeSystem();
    assert.equal(main(["plan", `${dms}/packages/automation`], system), 1);
    assert.equal(output(), "");
    assert.equal(
      errors(),
      `${dms}/packages/automation is the folder packages/automation of a git checkout. Name it as <path to the checkout>:packages/automation.\n`,
    );
  });
});

describe("plan stable tags", () => {
  test("a tag above the version of package.json on the default branch is never the stable release", () => {
    const accidental = repository("accidental-major", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("accidental-major", "1.24.0"),
      });
      git(path, "tag", "v2.0.1");
      commit(path, "chore(release): v1.24.1", {
        "package.json": manifest("accidental-major", "1.24.1"),
      });
      git(path, "tag", "v1.24.1");
      commit(path, "fix: close the socket (#512)", {
        "src/socket.ts": "export {};\n",
      });
    });
    const planned = fakeSystem();
    assert.equal(
      main(["plan", accidental], planned.system),
      0,
      planned.errors(),
    );
    assert.equal(
      planned.output(),
      [
        "Release plan from main, 1 package: 1 to release",
        "",
        `1. @antelopejs/accidental-major 1.24.1 -> 1.24.2 (patch)  AntelopeJS/accidental-major@${short(tip(accidental))}`,
        "     fix: close the socket (#512)",
        "",
      ].join("\n"),
    );

    const untagged = repository("accidental-only", (path) => {
      commit(path, "feat: first", {
        "package.json": manifest("accidental-only", "1.24.1"),
      });
      git(path, "tag", "v2.0.0");
      git(path, "tag", "v2.0.1");
      commit(path, "fix: close the socket (#512)", {
        "src/socket.ts": "export {};\n",
      });
    });
    const stopped = fakeSystem();
    assert.equal(main(["plan", untagged], stopped.system), 1);
    assert.equal(
      stopped.errors(),
      "@antelopejs/accidental-only has no release tag at or below 1.24.1, the version of its package.json on the default branch, only the higher tags v2.0.0, v2.0.1. Tag the release that version names, then plan again.\n",
    );
  });
});
