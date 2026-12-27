import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  DOCS_ACTION,
  GITLEAKS,
  GITLEAKS_CONFIG,
  parseInputs,
  run,
} from "./gates.mjs";
import {
  ciCaller,
  fakes,
  git,
  read,
  repo,
  root,
  write,
} from "./helpers/repo.ts";

const env = (
  cache: string,
  extra: Record<string, string> = {},
): NodeJS.ProcessEnv => ({
  ...process.env,
  ANTELOPEJS_CI_INPUTS: "",
  ANTELOPEJS_DIFF_BASE: "",
  ANTELOPEJS_CI_CACHE: cache,
  ...extra,
});

describe("the inputs", () => {
  test("come from the with: of the workflow job that calls ci-node.yml", async () => {
    const { cwd } = repo("caller", {
      ".github/workflows/release.yml":
        "on: push\njobs:\n  release:\n    uses: AntelopeJS/.github/.github/workflows/release-npm.yml@v2\n    with:\n      extra-commands: exit 9\n",
      ".github/workflows/ci.yml": ciCaller(
        "extra-commands: |\n  echo extra ran\n  exit 3",
      ),
    });
    const result = await run(["extra"], cwd, env(join(root, "caller-cache")));
    assert.equal(result.code, 1);
    assert.equal(
      result.output,
      "✖ extra exited 3\nextra ran\nantelopejs-ci: extra failed.\n",
    );
  });

  test("come from ANTELOPEJS_CI_INPUTS, the JSON of ci-node.yml's inputs, when CI sets it", async () => {
    const { cwd } = repo("json-inputs", {
      ".github/workflows/ci.yml": ciCaller("extra-commands: exit 3"),
    });
    const inputs = JSON.stringify({
      "extra-commands": "true",
      "docs-files": "",
      "module-locks": false,
    });
    assert.deepEqual(
      await run(
        ["extra"],
        cwd,
        env(join(root, "json-cache"), { ANTELOPEJS_CI_INPUTS: inputs }),
      ),
      { code: 0, output: "" },
    );
  });

  test("refuse an expression only GitHub evaluates", () => {
    assert.throws(
      () => parseInputs({ "docs-files": "${{ inputs.docs }}" }),
      /docs-files input is the expression/,
    );
    assert.deepEqual(parseInputs({ "module-locks": true }), {
      docsFiles: "",
      docsTypescriptProject: "",
      setupCommands: "",
      extraCommands: "",
      moduleLocks: true,
    });
  });
});

describe("a run", () => {
  test("gives the commands the pull request tier when ANTELOPEJS_CI_TIER is unset, and keeps the tier CI sets", async () => {
    const { cwd } = repo("tier", {
      ".github/workflows/ci.yml": ciCaller(
        'extra-commands: echo "tier=$ANTELOPEJS_CI_TIER" >&2; exit 3',
      ),
    });
    const { ANTELOPEJS_CI_TIER: _unset, ...bare } = env(
      join(root, "tier-cache"),
    );
    assert.equal(
      (await run(["extra"], cwd, bare)).output,
      "✖ extra exited 3\ntier=fast\nantelopejs-ci: extra failed.\n",
    );
    assert.equal(
      (await run(["extra"], cwd, { ...bare, ANTELOPEJS_CI_TIER: "nightly" }))
        .output,
      "✖ extra exited 3\ntier=nightly\nantelopejs-ci: extra failed.\n",
    );
  });

  test("prints nothing when every gate it runs passes", async () => {
    const { cwd } = repo("quiet", {
      ".github/workflows/ci.yml": ciCaller(
        "setup-commands: echo set up\nextra-commands: echo checked",
      ),
    });
    const bin = fakes("quiet", { pnpm: 0 });
    assert.deepEqual(
      await run(
        ["setup", "checks", "extra"],
        cwd,
        env(join(root, "quiet-cache"), { PATH: `${bin}:${process.env.PATH}` }),
      ),
      { code: 0, output: "" },
    );
    assert.equal(read(join(bin, "pnpm.log")), "run checks\n");
  });

  test("skips the ci:gates step of pnpm run checks, keeping the steps the caller skips", async () => {
    const { cwd } = repo("skip", {
      ".github/workflows/ci.yml": ciCaller("extra-commands: echo checked"),
    });
    const bin = join(root, "skip-bin");
    write(
      bin,
      {
        pnpm: `#!/usr/bin/env bash\necho "$ANTELOPEJS_CHECKS_SKIP" >> "${join(bin, "skips.log")}"\n`,
      },
      0o755,
    );
    const path = { PATH: `${bin}:${process.env.PATH}` };
    assert.deepEqual(
      await run(["checks"], cwd, env(join(root, "skip-cache"), path)),
      { code: 0, output: "" },
    );
    assert.deepEqual(
      await run(
        ["checks"],
        cwd,
        env(join(root, "skip-cache"), {
          ...path,
          ANTELOPEJS_CHECKS_SKIP: "test, lint",
        }),
      ),
      { code: 0, output: "" },
    );
    assert.equal(
      read(join(bin, "skips.log")),
      "ci:gates\ntest,lint,ci:gates\n",
    );
  });

  test("runs every gate after a failure and names each one that failed", async () => {
    const { cwd } = repo("failures", {
      ".github/workflows/ci.yml": ciCaller("extra-commands: exit 4"),
    });
    const bin = fakes("failures", { pnpm: 1 });
    const result = await run(
      ["extra", "checks"],
      cwd,
      env(join(root, "failures-cache"), { PATH: `${bin}:${process.env.PATH}` }),
    );
    assert.equal(result.code, 1);
    assert.equal(
      result.output,
      "✖ checks exited 1\npnpm said no\n✖ extra exited 4\nantelopejs-ci: checks, extra failed.\n",
    );
  });

  test("refuses a gate it does not know", async () => {
    const { cwd } = repo("unknown", {});
    assert.deepEqual(
      await run(["lint"], cwd, env(join(root, "unknown-cache"))),
      {
        code: 2,
        output:
          "Unknown gate lint. The gates: setup, docs, checks, skills, extra, module-locks, secrets.\n",
      },
    );
  });
});

describe("the skills gate", () => {
  const nothingRuns = (...skills: string[]) =>
    [
      "✖ skills exited 1",
      ...skills.map(
        (skill) =>
          `.agents/skills/${skill}: nothing runs it. Add it to the formal-checks input of ci-node.yml, or, for a test of the normal suite with no check.mjs, name that test file in its SKILL.md.`,
      ),
      "antelopejs-ci: skills failed.",
      "",
    ].join("\n");

  test("fails each formal-* skill that nothing runs", async () => {
    const { cwd } = repo("formal-unrun", {
      ".github/workflows/ci.yml": [
        ciCaller('formal-checks: \'[{"skill": "formal-lease-renewal"}]\''),
        "  other:",
        "    steps:",
        "      # node .agents/skills/formal-commented/check.mjs",
        "      - run: echo # formal-commented",
        "on.paths: [.agents/skills/formal-filtered/**]",
        "",
      ].join("\n"),
      ".agents/skills/formal-lease/check.mjs": "",
      ".agents/skills/formal-lease/SKILL.md": "Replays `test/lease.test.ts`.\n",
      ".agents/skills/formal-commented/check.mjs": "",
      ".agents/skills/formal-filtered/check.mjs": "",
      ".agents/skills/formal-gone/SKILL.md":
        "Run `test/gone.test.ts` or `dist/test/lease.test.js`.\n",
      ".agents/skills/formal-own/SKILL.md": "Run `own.test.mjs`.\n",
      ".agents/skills/formal-own/own.test.mjs": "",
      "test/lease.test.ts": "",
      "docs/checks.md": "node .agents/skills/formal-lease/check.mjs\n",
    });
    assert.deepEqual(
      await run(["skills"], cwd, env(join(root, "formal-unrun-cache"))),
      {
        code: 1,
        output: nothingRuns(
          "formal-commented",
          "formal-filtered",
          "formal-gone",
          "formal-lease",
          "formal-own",
        ),
      },
    );
  });

  test("passes a formal-* skill that formal-checks, a hand-written job, a runner or a named test runs", async () => {
    const { cwd } = repo("formal-run", {
      ".github/workflows/ci.yml": [
        ciCaller('formal-checks: \'[{"skill": "formal-input"}]\''),
        "  job:",
        "    steps:",
        "      - run: node .agents/skills/formal-job/check.mjs",
        "  matrix:",
        "    strategy:",
        "      matrix:",
        "        check: [formal-matrix]",
        "",
      ].join("\n"),
      ".agents/skills/formal-input/check.mjs": "",
      ".agents/skills/formal-job/check.mjs": "",
      ".agents/skills/formal-matrix/check.mjs": "",
      ".agents/skills/formal-runner/check.mjs": "",
      "checks/formal.ts":
        'export const command = [".agents/skills/formal-runner/check.mjs"];\n',
      ".agents/skills/formal-test/SKILL.md":
        "From `packages/a`, run `node --test tests/paging.test.cjs`.\n",
      "packages/a/tests/paging.test.cjs": "",
    });
    assert.deepEqual(
      await run(["skills"], cwd, env(join(root, "formal-run-cache"))),
      { code: 0, output: "" },
    );
  });
});

describe("the skills gate on a deleted workflow", () => {
  test("reads the workflows left in the checkout when one is deleted and not staged", async () => {
    const { cwd } = repo("deleted-workflow", {
      ".agents/skills/formal-a/SKILL.md": "# A\n",
      ".github/workflows/ci.yml": "jobs: { formal: { name: formal-a } }\n",
      ".github/workflows/old.yml": "jobs: {}\n",
    });
    rmSync(join(cwd, ".github/workflows/old.yml"));
    assert.deepEqual(
      await run(["skills"], cwd, env(join(root, "deleted-workflow-cache"))),
      { code: 0, output: "" },
    );
  });
});

describe("the docs gate", () => {
  test("runs the pinned docs action's check on the caller's docs-files and TypeScript project", async () => {
    const { cwd } = repo("docs", {
      ".github/workflows/ci.yml": ciCaller(
        "docs-files: |\n  README.md\n  docs\ndocs-typescript-project: docs/tsconfig.json",
      ),
    });
    const cache = join(root, "docs-cache");
    const log = join(root, "docs-check.log");
    write(cache, {
      [`docs-${DOCS_ACTION.commit}/actions/docs/check.mjs`]: [
        'import { appendFileSync } from "node:fs";',
        'if (process.argv[2] === "--print-standard") { console.log("false"); process.exit(0); }',
        `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), vale: process.env.VALE_BIN ?? null }));`,
        'console.log("docs/guide.md: 3100 words, above the 3000 the Docs standard allows");',
        "process.exit(1);",
      ].join("\n"),
    });
    const result = await run(["docs"], cwd, env(cache));
    assert.equal(
      result.output,
      "✖ docs exited 1\ndocs/guide.md: 3100 words, above the 3000 the Docs standard allows\nantelopejs-ci: docs failed.\n",
    );
    assert.deepEqual(JSON.parse(read(log)), {
      args: [
        "--files",
        "README.md\ndocs\n",
        "--typescript-project",
        "docs/tsconfig.json",
      ],
      vale: null,
    });
  });

  test("passes a repository whose workflow lists no docs-files", async () => {
    const { cwd } = repo("no-docs", {
      ".github/workflows/ci.yml": ciCaller("extra-commands: true"),
    });
    assert.deepEqual(
      await run(["docs"], cwd, env(join(root, "no-docs-cache"))),
      { code: 0, output: "" },
    );
  });
});

describe("the skills gate", () => {
  test("runs the agent-skills CLI at a full commit, not at a branch that moves", async () => {
    const { cwd } = repo(
      "skills",
      {
        "package.json": JSON.stringify({ antelopeJs: { skills: ["skills"] } }),
      },
      { "skills/query/SKILL.md": "# Query\n" },
    );
    const bin = fakes("skills", { npx: 0 });
    assert.deepEqual(
      await run(
        ["skills"],
        cwd,
        env(join(root, "skills-cache"), {
          PATH: `${bin}:${process.env.PATH}`,
        }),
      ),
      { code: 0, output: "" },
    );
    const [check, evals] = read(join(bin, "npx.log")).split("\n");
    const cli = /^-y github:AntelopeJS\/agent-skills#[0-9a-f]{40} evals /;
    assert.match(check ?? "", cli);
    assert.match(evals ?? "", cli);
  });
});

describe("the skills gate commands", () => {
  const publishing = {
    "package.json": JSON.stringify({ antelopeJs: { skills: ["skills"] } }),
  };
  const skill = { "skills/query/SKILL.md": "# Query\n" };
  const skillsGate = (
    name: string,
    cwd: string,
    extra: Record<string, string> = {},
  ) => {
    const bin = fakes(name, { npx: 1 });
    return run(
      ["skills"],
      cwd,
      env(join(root, `${name}-cache`), {
        PATH: `${bin}:${process.env.PATH}`,
        ...extra,
      }),
    );
  };

  test("run in the bash 3.2 of macOS, which has no mapfile", async () => {
    write(root, { "bash32.sh": "enable -n mapfile readarray\n" });
    const { cwd } = repo("bash32", publishing);
    assert.deepEqual(
      await skillsGate("bash32", cwd, { BASH_ENV: join(root, "bash32.sh") }),
      { code: 0, output: "" },
    );
  });

  test("fail the gate when a manifest does not parse or the diff base does not resolve", async () => {
    const malformed = repo(
      "malformed",
      { ...publishing, "fixtures/package.json": "{" },
      skill,
    );
    assert.equal((await skillsGate("malformed", malformed.cwd)).code, 1);
    const unknown = repo("unknown-base", publishing, skill);
    assert.equal(
      (
        await skillsGate("unknown-base", unknown.cwd, {
          ANTELOPEJS_DIFF_BASE: "no-such-commit",
        })
      ).code,
      1,
    );
  });

  test("evaluate the skills of a folder whose name is not ASCII", async () => {
    const { cwd } = repo(
      "non-ascii",
      { "données/package.json": publishing["package.json"] },
      { "données/skills/query/SKILL.md": "# Query\n" },
    );
    assert.equal((await skillsGate("non-ascii", cwd)).code, 1);
  });
});

describe("the secrets gate", () => {
  test("scans the commits since the remote default branch with the org rules", async () => {
    const { cwd, base } = repo("secrets", {});
    const cache = join(root, "secrets-cache");
    const platform = `${process.platform}_${process.arch}`;
    assert.ok(
      GITLEAKS.sha256.has(platform),
      `no pinned gitleaks for ${platform}`,
    );
    const log = join(root, "gitleaks.log");
    write(
      cache,
      {
        [`gitleaks-${GITLEAKS.version}-${platform}/gitleaks`]: `#!/usr/bin/env bash\necho "$*" > "${log}"\necho "Finding: sk-ant-REDACTED"\nexit 1\n`,
      },
      0o755,
    );
    const result = await run(["secrets"], cwd, env(cache));
    assert.equal(
      result.output,
      "✖ secrets exited 1\nFinding: sk-ant-REDACTED\nantelopejs-ci: secrets failed.\n",
    );
    assert.equal(
      read(log),
      `git --no-banner --no-color --redact --verbose --exit-code 1 --config ${GITLEAKS_CONFIG} --log-opts=${base}..HEAD .\n`,
    );
  });
});

describe("the secrets gate diff base", () => {
  const cache = join(root, "secrets-base-cache");
  const log = join(root, "secrets-base.log");
  write(
    cache,
    {
      [`gitleaks-${GITLEAKS.version}-${process.platform}_${process.arch}/gitleaks`]: `#!/usr/bin/env bash\necho "$*" > "${log}"\n`,
    },
    0o755,
  );

  test("fails instead of scanning nothing when the base does not resolve", async () => {
    const { cwd } = repo("secrets-base", {});
    const result = await run(
      ["secrets"],
      cwd,
      env(cache, { ANTELOPEJS_DIFF_BASE: "no-such-commit" }),
    );
    assert.equal(result.code, 1);
    assert.match(result.output, /no-such-commit is not a commit/);
  });

  test("scans the first commit of a repository that has no other", async () => {
    const cwd = join(root, "first-commit");
    write(cwd, { "README.md": "# Example\n" });
    git(cwd, "init", "--quiet", "--initial-branch=main");
    git(cwd, "add", "--all");
    git(cwd, "commit", "--quiet", "-m", "first");
    assert.deepEqual(await run(["secrets"], cwd, env(cache)), {
      code: 0,
      output: "",
    });
    assert.match(read(log), / --log-opts=HEAD \.\n$/);
  });
});

describe("the secrets gate on Windows", () => {
  test("runs the pinned gitleaks.exe", async (context) => {
    const { cwd } = repo("secrets-windows", {});
    const cache = join(root, "secrets-windows-cache");
    write(
      cache,
      {
        [`gitleaks-${GITLEAKS.version}-windows_x64/gitleaks.exe`]:
          "#!/usr/bin/env bash\nexit 0\n",
      },
      0o755,
    );
    const { platform, arch } = process;
    context.after(() => {
      Object.defineProperty(process, "platform", { value: platform });
      Object.defineProperty(process, "arch", { value: arch });
    });
    Object.defineProperty(process, "platform", { value: "win32" });
    Object.defineProperty(process, "arch", { value: "x64" });
    assert.deepEqual(await run(["secrets"], cwd, env(cache)), {
      code: 0,
      output: "",
    });
  });
});

describe("the module-locks gate", () => {
  test("fails on an antelope-lock/ file that is not committed when the caller sets module-locks", async () => {
    const { cwd } = repo("locks", {
      ".github/workflows/ci.yml": ciCaller("module-locks: true"),
    });
    write(cwd, { "antelope-lock/api.json": "{}\n" });
    const result = await run(
      ["module-locks"],
      cwd,
      env(join(root, "locks-cache")),
    );
    assert.equal(result.code, 1);
    assert.match(
      result.output,
      /^✖ module-locks exited 1\n\?\? antelope-lock\/api\.json\nThese antelope-lock\/ files are not committed/,
    );
  });
});
