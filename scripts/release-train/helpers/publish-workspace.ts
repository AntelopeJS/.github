import { join } from "node:path";
import { commitFiles, git, root } from "../workflows-helpers.ts";

/** A bare remote of a workspace whose package `@antelopejs/x` was released at v0.12.1 and fixed since, with the manifest it released. */
export function workspaceRemote() {
  const bare = join(root, `release-workspace.git`);
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
  const seed = join(root, `release-workspace-seed`);
  git(root, "clone", "--quiet", bare, seed);
  const manifest = {
    name: "@antelopejs/x",
    version: "0.12.1",
    license: "Apache-2.0",
    dependencies: { "@antelopejs/interface-x": "workspace:^" },
    peerDependencies: { "@antelopejs/interface-x": "workspace:*" },
  };
  commitFiles(seed, "feat: first", {
    ".gitignore": "node_modules\npnpm-lock.yaml\n",
    "package.json": JSON.stringify({
      name: "workspace",
      private: true,
      scripts: { sync: "node sync.mjs" },
    }),
    "sync.mjs":
      'import { readFileSync, writeFileSync } from "node:fs";\nwriteFileSync("synced.txt", JSON.parse(readFileSync("packages/x/package.json", "utf8")).version);\n',
    "synced.txt": "0.12.1",
    "docs/x.md": "^0.12.1",
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "packages/interface-x/package.json": JSON.stringify({
      name: "@antelopejs/interface-x",
      version: "0.11.0",
    }),
    "packages/x/package.json": `${JSON.stringify(manifest, null, 2)}\n`,
    "packages/x/scripts/check-docs-module-version.mts":
      'import { readFileSync, writeFileSync } from "node:fs";\nif (process.argv.includes("--write")) writeFileSync("../../docs/x.md", `^${JSON.parse(readFileSync("package.json", "utf8")).version}`);\n',
    "packages/x/.release-it.json": JSON.stringify({
      git: { tagName: "v${version}" },
      github: { release: false },
    }),
  });
  git(seed, "tag", "v0.12.1");
  commitFiles(seed, "fix: x", { "packages/x/index.js": "x\n" });
  git(seed, "push", "--quiet", "origin", "main", "--tags");
  return { bare, manifest };
}
