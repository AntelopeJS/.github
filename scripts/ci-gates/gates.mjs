import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The docs action of tooling-configs that the docs gate runs, at the commit CI pins. Renovate updates this line. */
export const DOCS_ACTION = {
  repository: "AntelopeJS/tooling-configs",
  tag: "v0.12.2",
  commit: "c74ab4fb60a355c58c9faeb4ca61920c690f550e",
};

/** The agent-skills CLI that the skills gate runs, at the commit CI pins. Renovate updates this line. */
export const SKILLS_CLI = {
  repository: "AntelopeJS/agent-skills",
  tag: "agent-skills-v0.13.0",
  commit: "81b662572edcfc7866f99a56ee0ff86f97fbb3b8",
};

/** The gitleaks release the secrets gate runs, with the SHA-256 of its archive for each `<platform>_<arch>`. */
export const GITLEAKS = {
  version: "8.30.1",
  sha256: new Map([
    [
      "linux_x64",
      "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb",
    ],
    [
      "linux_arm64",
      "e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080",
    ],
    [
      "darwin_x64",
      "dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709",
    ],
    [
      "darwin_arm64",
      "b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5",
    ],
    [
      "windows_x64",
      "d29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e",
    ],
    [
      "windows_arm64",
      "b95f5e4f5c425cedca7ee203d9afd29597e692c4924a12ed42f970537c72cc0f",
    ],
  ]),
};

/** gitleaks' default rules plus the shapes GitGuardian flags that the defaults miss. */
export const GITLEAKS_CONFIG = join(
  dirname(fileURLToPath(import.meta.url)),
  "gitleaks.toml",
);

/**
 * The inputs of ci-node.yml that the gates read.
 * @typedef {{ docsFiles: string, docsTypescriptProject: string, setupCommands: string, extraCommands: string, moduleLocks: boolean }} Inputs
 */

/**
 * What one gate saw: its exit status and its output, stderr included.
 * @typedef {{ status: number, output: string }} Outcome
 */

/**
 * What every gate reads.
 * @typedef {{ root: string, inputs: Inputs, base: string, cache: string, env: NodeJS.ProcessEnv }} Context
 */

const CI_NODE = /^AntelopeJS\/\.github\/\.github\/workflows\/ci-node\.yml@/;

/** The tree git knows in every repository, which holds no file. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/**
 * Whether `value` is a mapping, as YAML and JSON parse one.
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Whether `value` is a string.
 * @param {unknown} value
 * @returns {value is string}
 */
const isText = (value) => typeof value === "string";

/**
 * The inputs of ci-node.yml from `values`, keyed by their ci-node.yml names as `toJSON(inputs)` or a caller's `with:` holds them.
 * @param {Record<string, unknown>} values
 * @returns {Inputs}
 */
export function parseInputs(values) {
  /** @param {string} name */
  const text = (name) => {
    const value = values[name];
    if (value === undefined || value === null) return "";
    const string = String(value);
    if (string.includes("${{"))
      throw new Error(
        `The ${name} input is the expression ${string}, which only GitHub evaluates.`,
      );
    return string;
  };
  return {
    docsFiles: text("docs-files"),
    docsTypescriptProject: text("docs-typescript-project"),
    setupCommands: text("setup-commands"),
    extraCommands: text("extra-commands"),
    moduleLocks: text("module-locks") === "true",
  };
}

/**
 * The `with:` of the first job, in file name order, of `root`'s workflows that calls ci-node.yml; empty when none does.
 * @param {string} root
 * @returns {Promise<Record<string, unknown>>}
 */
export async function callerInputs(root) {
  const { parse } = await import("yaml");
  const dir = join(root, ".github", "workflows");
  if (!existsSync(dir)) return {};
  for (const file of readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort()) {
    /** @type {unknown} */
    const workflow = parse(readFileSync(join(dir, file), "utf8"));
    const jobs =
      isRecord(workflow) && isRecord(workflow.jobs)
        ? Object.values(workflow.jobs)
        : [];
    for (const job of jobs) {
      if (isRecord(job) && isText(job.uses) && CI_NODE.test(job.uses))
        return isRecord(job.with) ? job.with : {};
    }
  }
  return {};
}

/**
 * Runs `script` in bash with errexit and pipefail, from `cwd`, and captures its output with stderr folded in.
 * @param {string} script
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 * @returns {Outcome}
 */
function bash(script, cwd, env) {
  const result = spawnSync(
    "bash",
    ["-euo", "pipefail", "-c", `exec 2>&1\n${script}`],
    {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 1024 * 1024 * 1024,
    },
  );
  return {
    status: result.status ?? 1,
    output: `${result.stdout ?? ""}${result.error ? `${result.error.message}\n` : ""}`,
  };
}

/**
 * The trimmed output of `git args` in `cwd`, or empty when it fails.
 * @param {string} cwd
 * @param {string[]} args
 */
function git(cwd, ...args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return result.status === 0 ? result.stdout.trim() : "";
}

/**
 * The commit the change is compared with: `ANTELOPEJS_DIFF_BASE` when set, else where HEAD left the remote default branch, else `HEAD^1`,
 * else the empty tree when HEAD is the first commit of a complete history.
 * @param {string} root
 * @param {NodeJS.ProcessEnv} env
 */
export function diffBase(root, env) {
  if (env.ANTELOPEJS_DIFF_BASE) return env.ANTELOPEJS_DIFF_BASE;
  const remote =
    git(root, "rev-parse", "--abbrev-ref", "origin/HEAD") || "origin/main";
  const left = git(root, "merge-base", "HEAD", remote);
  if (left !== "") return left;
  const first =
    git(root, "rev-list", "--count", "HEAD") === "1" &&
    git(root, "rev-parse", "--is-shallow-repository") === "false";
  return first ? EMPTY_TREE : "HEAD^1";
}

/**
 * The folder the gates keep their downloads in: `ANTELOPEJS_CI_CACHE`, else the runner's temporary folder, else the user cache.
 * @param {NodeJS.ProcessEnv} env
 */
function cacheDir(env) {
  if (env.ANTELOPEJS_CI_CACHE) return env.ANTELOPEJS_CI_CACHE;
  if (env.RUNNER_TEMP) return join(env.RUNNER_TEMP, "antelopejs-ci");
  return join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "antelopejs-ci");
}

/**
 * The folder `name` of `cache`, which `build` fills once in a scratch folder renamed into place, so runs side by side never read half of it.
 * @param {string} cache
 * @param {string} name
 * @param {(dir: string) => Outcome} build
 * @returns {{ dir: string } | { failure: Outcome }}
 */
function cached(cache, name, build) {
  const target = join(cache, name);
  if (existsSync(target)) return { dir: target };
  mkdirSync(cache, { recursive: true });
  const scratch = join(cache, `.${name}-${randomUUID()}`);
  mkdirSync(scratch);
  const outcome = build(scratch);
  if (outcome.status !== 0) {
    rmSync(scratch, { recursive: true, force: true });
    return { failure: outcome };
  }
  try {
    renameSync(scratch, target);
  } catch (error) {
    rmSync(scratch, { recursive: true, force: true });
    if (!existsSync(target)) throw error;
  }
  return { dir: target };
}

const FETCH_DOCS_ACTION = `
git init -q "$DIR"
git -C "$DIR" fetch -q --depth=1 "https://github.com/$REPOSITORY.git" "$COMMIT"
git -C "$DIR" -c core.autocrlf=false -c advice.detachedHead=false checkout -q FETCH_HEAD
npm ci --prefix "$DIR/actions/docs" --omit=dev --ignore-scripts --no-audit --no-fund --silent
`;

/**
 * The docs action's steps: its locked dependencies, Vale when the repository opts in to the Docs standard, then its check.
 * @param {Context} context
 * @returns {Outcome | undefined}
 */
function docs({ root, inputs, cache, env }) {
  if (inputs.docsFiles === "") return undefined;
  const fetched = cached(cache, `docs-${DOCS_ACTION.commit}`, (dir) =>
    bash(FETCH_DOCS_ACTION, root, {
      ...env,
      DIR: dir,
      REPOSITORY: DOCS_ACTION.repository,
      COMMIT: DOCS_ACTION.commit,
    }),
  );
  if ("failure" in fetched) return fetched.failure;
  const action = join(fetched.dir, "actions", "docs");
  /** @type {NodeJS.ProcessEnv} */
  const check = { ...env, CHECK: join(action, "check.mjs") };
  const standard = bash('node "$CHECK" --print-standard', root, check);
  if (standard.status !== 0) return standard;
  if (standard.output.trim().split("\n").at(-1) === "true") {
    const vale = cached(cache, `vale-${DOCS_ACTION.commit}`, (dir) =>
      bash('bash "$INSTALL" "$DIR" > /dev/null', root, {
        ...env,
        INSTALL: join(action, "install-vale.sh"),
        DIR: dir,
      }),
    );
    if ("failure" in vale) return vale.failure;
    check.VALE_BIN = join(
      vale.dir,
      process.platform === "win32" ? "vale.exe" : "vale",
    );
  }
  return bash(
    'node "$CHECK" --files "$DOCS_FILES" --typescript-project "$DOCS_TYPESCRIPT_PROJECT"',
    root,
    {
      ...check,
      DOCS_FILES: inputs.docsFiles,
      DOCS_TYPESCRIPT_PROJECT: inputs.docsTypescriptProject,
    },
  );
}

const SKILL_EVALS = `
listed=$(git ls-files -z ':(glob)package.json' ':(glob)**/package.json' | node -e 'const fs = require("fs"); const path = require("path"); for (const file of fs.readFileSync(0, "utf8").split("\\0").filter(Boolean)) { const skills = JSON.parse(fs.readFileSync(file, "utf8")).antelopeJs?.skills; for (const dir of Array.isArray(skills) ? skills : []) console.log(path.posix.join(path.posix.dirname(file), dir)); }')
if [ -z "$listed" ]; then
  exit 0
fi
dirs=()
while IFS= read -r dir; do
  dirs+=("$dir")
done <<< "$listed"
changed=$(git diff --name-only "$ANTELOPEJS_DIFF_BASE" HEAD -- "\${dirs[@]}")
if [ -z "$changed" ]; then
  exit 0
fi
args=()
for dir in "\${dirs[@]}"; do
  args+=(--skills "$dir")
done
cli="github:${SKILLS_CLI.repository}#${SKILLS_CLI.commit}"
npx -y --package="$cli" -- bash -c 'agent-skills evals check "$@" && agent-skills evals --published "$@" --min-recall 0.5 --min-precision 0.5' bash "\${args[@]}"
`;

/** A test file path as a SKILL.md names it. */
const TEST_PATH = /[\w./-]+\.(?:test|spec)\.[cm]?[jt]sx?(?![\w-])/g;

/** The `paths` or `paths-ignore` filter of a workflow: its key and what it holds, on the line or in the list below. */
const PATHS_FILTER =
  /^( *)paths(?:-ignore)?:.*\n(?:(?:\1 +|\1- ).*\n|\s*\n)*/gm;

/**
 * The formal-* skills of `.agents/skills/` that nothing runs. A workflow that names the skill, other than in a paths
 * filter or as a `<skill>/**` glob, runs it. Without one,
 * a skill with a check.mjs needs a tracked file outside `.agents/` that names that check.mjs, as a repository's own
 * runner does, and a skill without one is a test of the suite, which its SKILL.md names.
 * It reads the files itself: the ci-gates action has no YAML parser installed.
 * @param {string} root
 * @returns {string[]}
 */
function unrunFormalSkills(root) {
  /** @param {string[]} args */
  const lines = (...args) =>
    git(root, ...args)
      .split("\n")
      .filter(Boolean);
  const files = lines("ls-files", "--", ".agents/skills/formal-*");
  const skills = new Set(files.map((file) => file.split("/")[2] ?? ""));
  if (skills.size === 0) return [];
  /** @param {string} file */
  const text = (file) => readFileSync(join(root, file), "utf8");
  const workflows = lines("ls-files", "--", ".github/workflows")
    .filter((file) => existsSync(join(root, file)))
    .map((file) =>
      text(file)
        .replaceAll(/(^|\s)#.*$/gm, "")
        .replaceAll(PATHS_FILTER, ""),
    )
    .join("\n");
  const tests = lines(
    "ls-files",
    "--",
    ":(glob)**/*.test.*",
    ":(glob)**/*.spec.*",
  ).filter((file) => !file.startsWith(".agents/"));
  /** @param {string} skill */
  const runs = (skill) => {
    const named = new RegExp(
      `(?<![\\w-])${skill.replaceAll(".", "\\.")}(?![\\w-]|/\\*)`,
    );
    if (named.test(workflows)) return true;
    const folder = `.agents/skills/${skill}`;
    if (files.includes(`${folder}/check.mjs`))
      return (
        lines(
          "grep",
          "-lF",
          `${skill}/check.mjs`,
          "--",
          ".",
          ":(exclude).agents",
          ":(exclude).github/workflows",
          ":(exclude)*.md",
        ).length > 0
      );
    if (!files.includes(`${folder}/SKILL.md`)) return false;
    return (text(`${folder}/SKILL.md`).match(TEST_PATH) ?? []).some((path) =>
      tests.some((file) =>
        `/${file}`.endsWith(`/${path.replace(/^\.\//, "")}`),
      ),
    );
  };
  return [...skills].filter((skill) => !runs(skill));
}

/**
 * The evals of the published skills the change touches, after every formal-* skill is run by something.
 * @param {Context} context
 * @returns {Outcome}
 */
function skills({ root, base, env }) {
  const unrun = unrunFormalSkills(root);
  const evals = bash(SKILL_EVALS, root, {
    ...env,
    ANTELOPEJS_DIFF_BASE: base,
  });
  if (unrun.length === 0) return evals;
  const reports = unrun.map(
    (skill) =>
      `.agents/skills/${skill}: nothing runs it. Add it to the formal-checks input of ci-node.yml, or, for a test of the normal suite with no check.mjs, name that test file in its SKILL.md.\n`,
  );
  return {
    status: 1,
    output: `${reports.join("")}${evals.status === 0 ? "" : evals.output}`,
  };
}

const MODULE_LOCKS = `
changes=$(git status --porcelain --untracked-files=all -- ':(glob)**/antelope-lock/**')
if [ -n "$changes" ]; then
  printf '%s\\n' "$changes"
  echo "These antelope-lock/ files are not committed: commit them, and delete the lock of any version they replace."
  exit 1
fi
`;

/**
 * gitleaks, checksummed, over the commits since the diff base, with the org rules.
 * @param {Context} context
 * @returns {Outcome}
 */
function secrets({ root, base, cache, env }) {
  const windows = process.platform === "win32";
  const platform = `${windows ? "windows" : process.platform}_${process.arch}`;
  const extension = windows ? "zip" : "tar.gz";
  const sha256 = GITLEAKS.sha256.get(platform);
  if (sha256 === undefined)
    return {
      status: 1,
      output: `gitleaks ${GITLEAKS.version} has no pinned archive for ${platform}.\n`,
    };
  const installed = cached(
    cache,
    `gitleaks-${GITLEAKS.version}-${platform}`,
    (dir) => {
      const archive = join(dir, `gitleaks.${extension}`);
      const url = `https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS.version}/gitleaks_${GITLEAKS.version}_${platform}.${extension}`;
      const download = bash('curl -fsSL --retry 5 -o "$ARCHIVE" "$URL"', root, {
        ...env,
        ARCHIVE: archive,
        URL: url,
      });
      if (download.status !== 0) return download;
      const actual = createHash("sha256")
        .update(readFileSync(archive))
        .digest("hex");
      if (actual !== sha256)
        return {
          status: 1,
          output: `${url} has SHA-256 ${actual}, not the pinned ${sha256}.\n`,
        };
      return bash(
        windows
          ? 'unzip -q "$ARCHIVE" gitleaks.exe -d "$DIR" && rm "$ARCHIVE"'
          : 'tar -xzf "$ARCHIVE" -C "$DIR" gitleaks && rm "$ARCHIVE"',
        root,
        { ...env, ARCHIVE: archive, DIR: dir },
      );
    },
  );
  if ("failure" in installed) return installed.failure;
  if (
    base !== EMPTY_TREE &&
    !git(root, "rev-parse", "--verify", `${base}^{commit}`)
  )
    return {
      status: 1,
      output: `The diff base ${base} is not a commit of this checkout, so no commit was scanned. Fetch it, or set ANTELOPEJS_DIFF_BASE to a commit.\n`,
    };
  return bash(
    '"$GITLEAKS" git --no-banner --no-color --redact --verbose --exit-code 1 --config "$CONFIG" --log-opts="$RANGE" .',
    root,
    {
      ...env,
      GITLEAKS: join(installed.dir, windows ? "gitleaks.exe" : "gitleaks"),
      CONFIG: GITLEAKS_CONFIG,
      RANGE: base === EMPTY_TREE ? "HEAD" : `${base}..HEAD`,
    },
  );
}

/**
 * `skip`, the comma-separated steps of `ANTELOPEJS_CHECKS_SKIP`, with `ci:gates` added: `pnpm run checks` runs
 * that step, and this run already runs the other gates of its own.
 * @param {string | undefined} skip
 * @returns {string}
 */
function skipCiGates(skip) {
  const steps = (skip ?? "")
    .split(",")
    .map((step) => step.trim())
    .filter((step) => step !== "");
  return [...new Set([...steps, "ci:gates"])].join(",");
}

/** The tier a pull request gets, which the gates run in when CI sets none, so they run alike on a developer's machine. */
const DEFAULT_TIER = "fast";

/**
 * Every gate, in the order a run without arguments runs them.
 * @type {Map<string, (context: Context) => Outcome | undefined>}
 */
const RUNS = new Map([
  [
    "setup",
    ({ root, inputs, env }) =>
      inputs.setupCommands === ""
        ? undefined
        : bash(inputs.setupCommands, root, env),
  ],
  ["docs", docs],
  [
    "checks",
    ({ root, env }) =>
      bash("pnpm run checks", root, {
        ...env,
        ANTELOPEJS_CHECKS_SKIP: skipCiGates(env.ANTELOPEJS_CHECKS_SKIP),
      }),
  ],
  ["skills", skills],
  [
    "extra",
    ({ root, inputs, env }) =>
      inputs.extraCommands === ""
        ? undefined
        : bash(inputs.extraCommands, root, env),
  ],
  [
    "module-locks",
    ({ root, inputs, env }) =>
      inputs.moduleLocks ? bash(MODULE_LOCKS, root, env) : undefined,
  ],
  ["secrets", secrets],
]);

/**
 * Runs the gates `args` names, or every gate, in the repository around `cwd`, and reports only the ones that failed.
 * The inputs come from `ANTELOPEJS_CI_INPUTS`, the JSON of ci-node.yml's inputs, else from the workflow that calls ci-node.yml.
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<{ code: number, output: string }>}
 */
export async function run(args, cwd, env) {
  const unknown = args.filter((name) => !RUNS.has(name));
  if (unknown.length > 0)
    return {
      code: 2,
      output: `Unknown gate ${unknown.join(", ")}. The gates: ${[...RUNS.keys()].join(", ")}.\n`,
    };
  const root = git(cwd, "rev-parse", "--show-toplevel");
  if (root === "")
    return { code: 2, output: `${cwd} is not in a git repository.\n` };
  /** @type {unknown} */
  const values = env.ANTELOPEJS_CI_INPUTS
    ? JSON.parse(env.ANTELOPEJS_CI_INPUTS)
    : await callerInputs(root);
  if (!isRecord(values))
    return {
      code: 2,
      output:
        "ANTELOPEJS_CI_INPUTS is not the JSON object of ci-node.yml's inputs.\n",
    };
  const inputs = parseInputs(values);
  const tiered = {
    ...env,
    ANTELOPEJS_CI_TIER: env.ANTELOPEJS_CI_TIER || DEFAULT_TIER,
  };
  const context = {
    root,
    inputs,
    base: diffBase(root, env),
    cache: cacheDir(env),
    env: tiered,
  };
  const selected = [...RUNS.keys()].filter(
    (gate) => args.length === 0 || args.includes(gate),
  );
  const failed = selected.flatMap((gate) => {
    const outcome = RUNS.get(gate)?.(context);
    return outcome === undefined || outcome.status === 0
      ? []
      : [{ gate, ...outcome }];
  });
  if (failed.length === 0) return { code: 0, output: "" };
  const reports = failed.map(
    ({ gate, status, output }) => `✖ ${gate} exited ${status}\n${output}`,
  );
  const summary = `antelopejs-ci: ${failed.map(({ gate }) => gate).join(", ")} failed.\n`;
  return { code: 1, output: `${reports.join("")}${summary}` };
}
