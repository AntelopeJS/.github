import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { readText } from "./helpers/read.ts";
import {
  commitFiles,
  git,
  hermeticGit,
  fakeNpm,
  root,
  runStep,
  text,
} from "./workflows-helpers.ts";

const releaseIt = process.env.RELEASE_IT ?? "";
assert.ok(
  existsSync(releaseIt),
  "RELEASE_IT names the bin/release-it.js of release-it 19, which the stable run tests drive",
);

const realNpm = realpathSync(
  spawnSync("sh", ["-c", "command -v npm"], { encoding: "utf8" }).stdout.trim(),
);
const registryNpm = join(root, "readme-npm", "bin");
mkdirSync(registryNpm, { recursive: true });
symlinkSync(
  join(dirname(realNpm), "..", "node_modules"),
  join(registryNpm, "..", "node_modules"),
);
writeFileSync(
  join(registryNpm, "npm"),
  [
    "#!/bin/sh",
    'if [ "$1" = publish ]; then exit 0; fi',
    'if [ "$1" = view ] && [ "$3" = dist-tags.latest ]; then',
    '  echo "$2" >> "$NPM_VIEW_LOG"',
    '  case "$2" in',
    "    @antelopejs/stripe) echo 1.3.0; exit 0 ;;",
    "    @antelopejs/payment-subscriptions) echo 0.0.8; exit 0 ;;",
    '    *) echo "npm error code E404" >&2; exit 1 ;;',
    "  esac",
    "fi",
    `exec '${realNpm}' "$@"`,
    "",
  ].join("\n"),
);
chmodSync(join(registryNpm, "npm"), 0o755);
const ghOnly = join(root, "readme-gh");
mkdirSync(ghOnly);
symlinkSync(join(fakeNpm, "gh"), join(ghOnly, "gh"));

const source = (name: string, version: string, quote = '"'): string =>
  `      source: {\n        type: ${quote}package${quote},\n        package: ${quote}${name}${quote},\n        version: ${quote}${version}${quote},\n      },\n`;

const readme = (ranges: Record<string, string>, playground: string) => {
  const config = [
    "# mongodb\n\n```typescript [antelope.config.ts]\nexport default defineConfig({\n  modules: {\n",
    ...Object.entries(ranges).map(
      ([name, version]) => `    "${name}": {\n${source(name, version)}    },\n`,
    ),
    "  },\n});\n```\n",
  ].join("");
  return {
    "README.md": config,
    "playground/README.md": `# playground\n\n\`\`\`ts\nconst x = {\n${source("@antelopejs/mongodb", playground, "'")}};\n\`\`\`\n`,
    "docs/guide.md": config,
    "docs/nested/old.md": config,
  };
};

describe("release-npm.yml README config ranges", () => {
  test("a stable run gives each README and docs/*.md config example whose range readme:version refuses the tilde on the newest version, in the release commit", () => {
    const bare = join(root, "release-readme.git");
    git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
    const seed = join(root, "release-readme-seed");
    git(root, "clone", "--quiet", bare, seed);
    const kept = {
      "@antelopejs/payment-subscriptions": ">=0.0.5 <0.1.0",
      "@antelopejs/unpublished": "~0.1.0",
      "@antelopejs/edge": "latest",
      lodash: "~1.0.0",
    };
    const seeded = readme(
      {
        "@antelopejs/mongodb": "~1.8.6",
        "@antelopejs/stripe": "~1.2.2",
        ...kept,
      },
      "^1.8.0",
    );
    commitFiles(seed, "feat: first", {
      ".gitignore": "node_modules\n",
      "package.json": `${JSON.stringify({ name: "@antelopejs/mongodb", version: "1.8.6" }, null, 2)}\n`,
      "pnpm-workspace.yaml": 'packages:\n  - "./"\n  - "playground"\n',
      "playground/package.json": `${JSON.stringify({ name: "playground", private: true }, null, 2)}\n`,
      ".release-it.json": JSON.stringify({
        git: { tagName: "v${version}" },
        github: { release: false },
      }),
      ...seeded,
    });
    git(seed, "tag", "v1.8.6");
    commitFiles(seed, "feat: x", { "index.js": "x\n" });
    git(seed, "push", "--quiet", "origin", "main", "--tags");
    const runner = join(root, "release-readme-runner");
    git(root, "clone", "--quiet", bare, runner);
    mkdirSync(join(runner, "node_modules", ".bin"), { recursive: true });
    symlinkSync(releaseIt, join(runner, "node_modules", ".bin", "release-it"));
    const views = join(root, "release-readme-views.log");
    writeFileSync(views, "");
    const env = {
      ...hermeticGit,
      PATH: `${registryNpm}:${ghOnly}:${process.env.PATH ?? ""}`,
      NPM_VIEW_LOG: views,
      RELEASE_VERSION: "1.9.0",
    };
    let hooks = "";
    for (const [step, extra] of [
      ["Configure release identity", {}],
      ["Write the publish script", {}],
      ["Write the README ranges script", {}],
      [
        "Write release notes",
        {
          FAKE_PULLS: "[]",
          GITHUB_REPOSITORY: "AntelopeJS/mongodb",
          DEFAULT_BRANCH: "main",
        },
      ],
      [
        "Publish stable release",
        { GITHUB_TOKEN: "token", GITHUB_REF_NAME: "main" },
      ],
    ] as const) {
      const result = runStep(text, step, runner, { ...env, ...extra });
      assert.equal(
        result.status,
        0,
        `${step}\n${result.stdout}${result.stderr}`,
      );
      hooks = result.stderr;
    }
    const released = {
      ...readme(
        {
          "@antelopejs/mongodb": "~1.9.0",
          "@antelopejs/stripe": "~1.3.0",
          ...kept,
        },
        "~1.9.0",
      ),
      "docs/nested/old.md": seeded["docs/nested/old.md"],
    };
    assert.deepEqual(
      Object.keys(released).map((file) => git(bare, "show", `v1.9.0:${file}`)),
      Object.values(released).map((content) => content.trimEnd()),
    );
    assert.deepEqual(readText(views).split("\n").filter(Boolean).toSorted(), [
      "@antelopejs/payment-subscriptions",
      "@antelopejs/stripe",
      "@antelopejs/unpublished",
    ]);
    assert.match(
      hooks,
      /::warning::The README and docs version ranges of @antelopejs\/unpublished stay as they are: npm view @antelopejs\/unpublished failed\. npm error code E404/,
    );
    assert.equal(git(runner, "status", "--porcelain"), "");
  });
});

describe("release-npm.yml README ranges script", () => {
  test("a 0.x example written with a caret keeps it, as antelopejs-check-docs-version requires, and one written with a tilde keeps its tilde", () => {
    const workspace = join(root, "readme-caret");
    mkdirSync(workspace);
    git(workspace, "init", "--quiet");
    commitFiles(workspace, "feat: first", {
      "package.json": JSON.stringify({
        name: "@antelopejs/dms-media",
        version: "0.16.0",
      }),
      "pnpm-workspace.yaml": 'packages:\n  - "tilde"\n',
      "README.md": source("@antelopejs/dms-media", "^0.15.0"),
      "tilde/package.json": JSON.stringify({
        name: "@antelopejs/dms-tilde",
        version: "0.16.0",
      }),
      "tilde/README.md": source("@antelopejs/dms-tilde", "~0.15.0"),
    });
    assert.equal(
      runStep(text, "Write the README ranges script", workspace).status,
      0,
    );
    const written = spawnSync(
      "node",
      [join(root, "readme-ranges.cjs"), workspace],
      { encoding: "utf8" },
    );
    assert.equal(written.status, 0, written.stderr);
    const lint = spawnSync(
      "node",
      [
        join(
          import.meta.dirname,
          "../../node_modules/@antelopejs/tooling-configs/dist/bin/check-docs-version.mjs",
        ),
      ],
      { cwd: workspace, encoding: "utf8" },
    );
    assert.equal(lint.status, 0, lint.stderr);
    assert.match(
      readText(join(workspace, "tilde/README.md")),
      /version: "~0\.16\.0"/,
    );
  });

  test("the README ranges script reads the listing whether pnpm prints one array or one per workspace project", () => {
    const bin = join(root, "readme-pnpm", "bin");
    mkdirSync(bin, { recursive: true });
    const workspace = join(root, "readme-pnpm", "workspace");
    mkdirSync(join(workspace, "frontend-vue"), { recursive: true });
    const project = (name: string, path: string) =>
      `[\n  {\n    "name": "${name}",\n    "version": "0.10.1",\n    "path": "${path}"\n  }\n]\n`;
    const listing = join(root, "readme-pnpm", "listing.txt");
    writeFileSync(join(bin, "pnpm"), `#!/bin/sh\ncat '${listing}'\n`);
    chmodSync(join(bin, "pnpm"), 0o755);
    writeFileSync(
      join(workspace, "README.md"),
      `\`\`\`ts\nconst x = {\n${source("@antelopejs/dms-api", "~0.9.0")}};\n\`\`\`\n`,
    );
    writeFileSync(
      join(workspace, "frontend-vue", "README.md"),
      `\`\`\`ts\nconst x = {\n${source("@antelopejs/dms-api", "~0.9.0")}};\n\`\`\`\n`,
    );
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` };
    assert.equal(
      runStep(text, "Write the README ranges script", workspace, env).status,
      0,
    );
    for (const output of [
      project("@antelopejs/dms-api", workspace) +
        project("frontend-vue", join(workspace, "frontend-vue")),
      project("@antelopejs/dms-api", workspace).replace(
        /\]\n$/,
        `,\n  {"name": "frontend-vue", "path": "${join(workspace, "frontend-vue")}"}\n]\n`,
      ),
    ]) {
      writeFileSync(listing, output);
      for (const file of ["README.md", "frontend-vue/README.md"])
        writeFileSync(
          join(workspace, file),
          `\`\`\`ts\nconst x = {\n${source("@antelopejs/dms-api", "~0.9.0")}};\n\`\`\`\n`,
        );
      const result = spawnSync(
        "node",
        [join(root, "readme-ranges.cjs"), workspace],
        { encoding: "utf8", env },
      );
      assert.equal(result.status, 0, result.stderr);
      for (const file of ["README.md", "frontend-vue/README.md"])
        assert.match(readText(join(workspace, file)), /version: "~0\.10\.1"/);
    }
  });
});
