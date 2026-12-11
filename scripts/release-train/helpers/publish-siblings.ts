import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { commitFiles, repository, root } from "../workflows-helpers.ts";
import { realNpm, recordingNpm } from "../workflows-release-it.ts";

export const siblingManifest = (
  name: string,
  version: string,
  dependencies: Record<string, string> = {},
) => `${JSON.stringify({ name, version, dependencies })}\n`;

/** A workspace whose package pins three interface siblings, with the commits that change two of them and the npm views that tell which sibling already has a preview. */
export function siblingsRepository() {
  const { directory, sha: first } = repository(`release-siblings`, {
    "package.json": JSON.stringify({ name: "workspace", private: true }),
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "packages/interface-x/package.json": siblingManifest(
      "@antelopejs/interface-x",
      "0.10.0",
    ),
    "packages/interface-x/.release-it.json": "{}\n",
    "packages/interface-y/package.json": siblingManifest(
      "@antelopejs/interface-y",
      "0.4.0",
    ),
    "packages/interface-y/.release-it.json": "{}\n",
    "packages/interface-z/package.json": siblingManifest(
      "@antelopejs/interface-z",
      "0.2.0",
    ),
    "packages/interface-z/.release-it.json": "{}\n",
    "packages/x/test/fixture/package.json": siblingManifest(
      "@antelopejs/interface-x",
      "0.0.0",
    ),
    "packages/x/package.json": siblingManifest("@antelopejs/x", "0.12.1", {
      "@antelopejs/interface-x": "workspace:^",
      "@antelopejs/interface-y": "workspace:^",
      "@antelopejs/interface-z": "workspace:^",
    }),
    "packages/x/.release-it.json": "{}\n",
  });
  const previewed = commitFiles(directory, "fix: y and z", {
    "packages/interface-y/index.js": "y\n",
    "packages/interface-z/index.js": "z\n",
    "packages/interface-z/index.d.ts": "export declare const z: string;\n",
  });
  const sha = commitFiles(directory, "feat: x", {
    "packages/interface-x/index.js": "x\n",
    "packages/interface-x/index.d.ts": "export declare const x: number;\n",
    "packages/x/index.js": "x\n",
  });
  const views = join(root, `release-npm-views.tsv`);
  writeFileSync(
    views,
    [
      ["@antelopejs/x version", "0.12.1"],
      ["@antelopejs/x@next gitHead", first],
      ["@antelopejs/interface-x version", "0.10.0"],
      ["@antelopejs/interface-x@next gitHead", first],
      ["@antelopejs/interface-y version", "0.4.0"],
      ["@antelopejs/interface-y@next gitHead", previewed],
      ["@antelopejs/interface-y@next version", "0.4.0-next.1.g0000000"],
      ["@antelopejs/interface-z version", "0.2.0"],
      ["@antelopejs/interface-z@next gitHead", previewed],
      ["@antelopejs/interface-z@next version", "0.2.1-next.2.g1111111"],
      [
        "@antelopejs/interface-z@0.2.1-next.2.g1111111 version",
        "0.2.1-next.2.g1111111",
      ],
    ]
      .map((row) => row.join("\t"))
      .join("\n") + "\n",
  );
  const registry = join(root, `release-registry-npm`);
  mkdirSync(registry);
  writeFileSync(
    join(registry, "npm"),
    `#!/bin/sh\nif [ "$1" = view ] && [ "$2 $3" = "$FAKE_DOWN" ]; then echo "npm error code E500" >&2; exit 1; fi\nif [ "$1" = view ]; then awk -F '\\t' -v key="$2 $3" '$1 == key { print $2; found = 1 } END { exit !found }' "$FAKE_VIEWS" && exit 0; echo "npm error code E404" >&2; exit 1; fi\nexec '${realNpm}' "$@"\n`,
  );
  chmodSync(join(registry, "npm"), 0o755);
  const suffix = `next.3.g${sha.slice(0, 7)}`;
  return { directory, sha, views, registry, suffix };
}

/** An npm shim that packs each stable sibling from a fixed tarball, answers views from the registry shim, and records the rest. */
export function packingNpm(registry: string): string {
  const stable = join(root, "release-siblings-stable");
  const tarballs = Object.entries({
    "@antelopejs/interface-x@0.10.0": "export declare const x: string;\n",
    "@antelopejs/interface-z@0.2.0": "export declare const z: string;\n",
  }).map(([spec, declaration]) => {
    const [name = "", version = ""] = spec.split(/(?!^)@/);
    const source = join(stable, spec);
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, "package.json"), siblingManifest(name, version));
    writeFileSync(join(source, "index.d.ts"), declaration);
    const pack = spawnSync(
      realNpm,
      ["pack", "--silent", "--pack-destination", stable],
      { cwd: source, encoding: "utf8" },
    );
    assert.equal(pack.status, 0, pack.stderr);
    return [spec, join(stable, pack.stdout.trim())];
  });
  writeFileSync(
    join(stable, "tarballs.tsv"),
    tarballs.map((row) => row.join("\t")).join("\n") + "\n",
  );
  const packing = join(root, "release-siblings-npm", "bin");
  mkdirSync(packing, { recursive: true });
  symlinkSync(
    join(dirname(realNpm), "..", "node_modules"),
    join(packing, "..", "node_modules"),
  );
  writeFileSync(
    join(packing, "npm"),
    `#!/bin/sh\nif [ "$1" = pack ] && [ "$3" = --pack-destination ]; then tarball=$(awk -F '\\t' -v key="$2" '$1 == key { print $2 }' "${join(stable, "tarballs.tsv")}"); [ -n "$tarball" ] || { echo "npm error code E404" >&2; exit 1; }; cp "$tarball" "$4"; exit 0; fi\nif [ "$1" = view ]; then exec '${join(registry, "npm")}' "$@"; fi\nexec '${join(recordingNpm, "npm")}' "$@"\n`,
  );
  chmodSync(join(packing, "npm"), 0o755);
  return packing;
}

/** The previews the resolve step pins, for the commit whose preview suffix is `suffix`. */
export const siblingPins = (suffix: string) => ({
  "@antelopejs/interface-x": {
    preview: `0.10.1-${suffix}`,
    latest: "0.10.0",
    directory: "packages/interface-x",
  },
  "@antelopejs/interface-z": {
    preview: "0.2.1-next.2.g1111111",
    latest: "0.2.0",
    directory: "packages/interface-z",
  },
});
