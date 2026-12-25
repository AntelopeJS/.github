import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { dispatches, dms, fakeSystem, interfaceDatabase } from "./fixtures.ts";
import { main } from "./train.ts";
import { readText, listDirectory } from "./helpers/read.ts";

const read = (path: string): string => readText(new URL(path, import.meta.url));
const caller = read("./frozen-caller.yml");
const release = read("../../.github/workflows/release-npm.yml");
const scratch = mkdtempSync(join(tmpdir(), "release-caller-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function block(text: string, path: readonly string[]): string[] {
  let lines = text.split("\n");
  for (const key of path) {
    const start = lines.findIndex(
      (line) =>
        line.trimStart() === `${key}:` ||
        line.trimStart().startsWith(`${key}: `),
    );
    assert.notEqual(start, -1, `no ${path.join(".")}`);
    const indent =
      (lines[start] ?? "").length - (lines[start] ?? "").trimStart().length;
    const end = lines.findIndex(
      (line, index) =>
        index > start &&
        line.trim() !== "" &&
        line.length - line.trimStart().length <= indent,
    );
    lines = lines.slice(start + 1, end === -1 ? undefined : end);
  }
  return lines;
}

function entries(text: string, path: readonly string[]): Map<string, string[]> {
  const lines = block(text, path).filter((line) => line.trim() !== "");
  const indent = Math.min(
    ...lines.map((line) => line.length - line.trimStart().length),
  );
  const found = new Map<string, string[]>();
  let current = "";
  for (const line of lines) {
    if (line.length - line.trimStart().length === indent) {
      current = line.trim().replace(/:.*$/, "");
      found.set(
        current,
        line.trim().includes(": ")
          ? [line.trim().slice(current.length + 2)]
          : [],
      );
    } else found.get(current)?.push(line.trim());
  }
  return found;
}

const declared = [...entries(caller, ["workflow_dispatch", "inputs"]).keys()];

function wrapperOf(registry: string) {
  const file = `release-npm-${registry}.yml`;
  const entry = read(`../../.github/workflows/${file}`);
  const job =
    registry === "public"
      ? caller
      : caller
          .replace("release-npm-public.yml", file)
          .replace("  id-token: write\n", "")
          .replace(
            /(\n {6}RELEASE_APP_PRIVATE_KEY: .*\n)/,
            "$1      NPM_ANTELOPE_TOKEN: ${{ secrets.NPM_ANTELOPE_TOKEN }}\n",
          );
  return { file, entry, job };
}

function registerWrapperTests(registry: string): void {
  const { file, entry, job } = wrapperOf(registry);

  test(`calls ${file} with inputs, secrets and permissions it accepts`, () => {
    assert.match(
      job,
      new RegExp(
        `uses: AntelopeJS/\\.github/\\.github/workflows/${file.replace(".", "\\.")}@v2\\n`,
      ),
    );
    const accepted = entries(entry, ["workflow_call", "inputs"]);
    const passed = [...entries(job, ["jobs", "release", "with"]).keys()];
    assert.deepEqual(
      passed.filter((name) => !accepted.has(name)),
      [],
    );
    const required = [...accepted]
      .filter(([, lines]) => lines.includes("required: true"))
      .map(([name]) => name);
    assert.deepEqual(
      required.filter((name) => !passed.includes(name)),
      [],
    );
    const declaredSecrets = entries(entry, ["workflow_call", "secrets"]);
    assert.deepEqual(
      [...declaredSecrets].filter(([, lines]) =>
        lines.includes("required: true"),
      ),
      [],
    );
    const passedSecrets = entries(job, ["jobs", "release", "secrets"]);
    assert.deepEqual(
      [...passedSecrets.keys()].sort(),
      [...declaredSecrets.keys()].sort(),
      `the caller forwards every secret ${file} declares`,
    );
    for (const [name, value] of passedSecrets)
      assert.deepEqual(value, [`\${{ secrets.${name} }}`]);
    const granted = entries(job, ["permissions"]);
    for (const [scope, [level = ""]] of entries(entry, [
      "jobs",
      "release",
      "permissions",
    ])) {
      const grant = granted.get(scope)?.[0];
      assert.ok(
        level === "read"
          ? grant === "read" || grant === "write"
          : grant === level,
        `${file} asks ${scope}: ${level}, the caller grants ${grant}`,
      );
    }
  });

  test(`${file} forwards every input but integration-branch and every secret to release-npm.yml, and names its registry`, () => {
    const forwarded = entries(entry, ["jobs", "release", "with"]);
    assert.deepEqual(
      [...forwarded.keys()].sort(),
      [...entries(release, ["workflow_call", "inputs"]).keys()].sort(),
    );
    assert.deepEqual(forwarded.get("registry"), [registry]);
    const declaredInputs = entries(entry, ["workflow_call", "inputs"]);
    assert.deepEqual(
      [...declaredInputs.keys()].filter((name) => !forwarded.has(name)),
      ["integration-branch"],
    );
    assert.equal(
      declaredInputs
        .get("integration-branch")
        ?.some((line) => line.startsWith("default:")),
      false,
    );
    for (const name of declaredInputs.keys())
      if (forwarded.has(name))
        assert.deepEqual(forwarded.get(name), [`\${{ inputs.${name} }}`]);
    const secrets = entries(entry, ["jobs", "release", "secrets"]);
    assert.deepEqual(
      [...secrets.keys()],
      [...entries(entry, ["workflow_call", "secrets"]).keys()],
    );
    for (const [name, value] of secrets)
      assert.deepEqual(value, [`\${{ secrets.${name} }}`]);
  });
}

function registerDispatchTests(registry: string): void {
  const { file, entry, job } = wrapperOf(registry);

  test(`${file} resolves the caller's preview and stable dispatches without any other input`, () => {
    const step = (() => {
      const lines = release.split("\n");
      const start = lines.indexOf("      - name: Resolve release mode");
      const run = lines.indexOf("        run: |", start);
      const body: string[] = [];
      for (const line of lines.slice(run + 1)) {
        if (line !== "" && !line.startsWith("          ")) break;
        body.push(line.slice(10));
      }
      return body.join("\n");
    })();
    writeFileSync(join(scratch, "mode.sh"), step);
    const accepted = entries(entry, ["workflow_call", "inputs"]);
    const wired = entries(job, ["jobs", "release", "with"]);
    const forwarded = entries(entry, ["jobs", "release", "with"]);
    const stepEnv = entries(
      release.slice(release.indexOf("      - name: Resolve release mode")),
      ["env"],
    );
    const resolve = (
      event: string,
      ref: string,
      dispatched: Record<string, string>,
      pullRequest = "",
    ) => {
      const input = (name: string): string => {
        const [, passed, isTrue] =
          /^\$\{\{ inputs\.([\w-]+)( == true)? \}\}$/.exec(
            wired.get(name)?.[0] ?? "",
          ) ?? [];
        const value =
          passed === undefined
            ? undefined
            : (new Map(Object.entries(dispatched)).get(passed) ?? "");
        if (value !== undefined)
          return isTrue === undefined ? value : String(value === "true");
        const fallback =
          accepted
            .get(name)
            ?.find((line) => line.startsWith("default: "))
            ?.slice(9) ?? "";
        return fallback.replace(/^"(.*)"$/, "$1");
      };
      const expression = (value: string): string => {
        if (value === "${{ github.event.repository.default_branch }}")
          return "main";
        if (value === "${{ github.event.pull_request.number }}")
          return pullRequest;
        const name = /^\$\{\{ inputs\.([\w-]+) \}\}$/.exec(value)?.[1];
        assert.ok(name !== undefined, `the test cannot evaluate ${value}`);
        const passed = /^\$\{\{ inputs\.([\w-]+) \}\}$/.exec(
          forwarded.get(name)?.[0] ?? "",
        )?.[1];
        assert.ok(passed !== undefined, `${file} does not forward ${name}`);
        return input(passed);
      };
      const env = Object.fromEntries(
        [...stepEnv].map(([name, [value = ""]]) => [name, expression(value)]),
      );
      const output = join(scratch, `output-${event}`);
      writeFileSync(output, "");
      const result = spawnSync(
        "bash",
        ["--noprofile", "--norc", "-eo", "pipefail", join(scratch, "mode.sh")],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            GITHUB_OUTPUT: output,
            GITHUB_EVENT_NAME: event,
            GITHUB_REF: ref,
            ...env,
          },
        },
      );
      return [result.status, readText(output), result.stderr];
    };
    assert.doesNotMatch(
      caller,
      /^ {2}push:$/m,
      "the frozen caller publishes nothing on a push",
    );
    const dispatched = {
      "release-version": "0.5.0",
      "release-commit": "a".repeat(40),
      "dependency-ranges": "{}",
      preview: "false",
    };
    assert.deepEqual(Object.keys(dispatched), declared);
    assert.deepEqual(
      resolve("workflow_dispatch", "refs/heads/main", dispatched),
      [0, "mode=stable\n", ""],
    );
    assert.deepEqual(
      resolve("workflow_dispatch", "refs/heads/main", { preview: "true" }),
      [0, "mode=preview\ntag=next\n", ""],
    );
    assert.deepEqual(
      resolve("workflow_dispatch", "refs/heads/work/ant-12-cache", {
        preview: "true",
      }),
      [0, "mode=preview\ntag=next\n", ""],
    );
    assert.deepEqual(resolve("workflow_dispatch", "refs/heads/main", {}), [
      1,
      "",
      "A dispatch of main needs release-commit as the 40-character SHA of the planned commit, got ''.\n",
    ]);
  });
}

describe("the frozen caller", () => {
  test("declares every input the release train dispatches for a package at the root", () => {
    const { system, calls } = fakeSystem();
    assert.equal(main(["go", interfaceDatabase], system), 0);
    const sent = dispatches(calls).flatMap(([, ...fields]) =>
      fields.map((field) => field.slice(0, field.indexOf("="))),
    );
    assert.ok(sent.length > 0);
    assert.deepEqual(
      sent.filter((name) => !declared.includes(name)),
      [],
    );
  });

  test("a nested package adds only package-directory, which antelopejs-sync declares for it", () => {
    const { system, calls } = fakeSystem();
    assert.equal(main(["go", `${dms}:packages/automation`], system), 0);
    const sent = dispatches(calls).flatMap(([, ...fields]) =>
      fields.map((field) => field.slice(0, field.indexOf("="))),
    );
    assert.deepEqual(
      sent.filter((name) => !declared.includes(name)),
      ["package-directory"],
    );
  });

  test("release-npm.yml takes a registry beside inputs that default as the wrappers' do, so a caller passes only what it needs", () => {
    const accepted = entries(release, ["workflow_call", "inputs"]);
    assert.deepEqual(
      [...accepted]
        .filter(([, lines]) => lines.includes("required: true"))
        .map(([name]) => name),
      ["registry"],
    );
    assert.equal(accepted.has("integration-branch"), false);
    const inputDefaults = (lines: string[] | undefined) =>
      lines?.filter(
        (line) => line.startsWith("default: ") || line.startsWith("type: "),
      );
    for (const file of ["release-npm-public.yml", "release-npm-private.yml"]) {
      const wrapper = entries(read(`../../.github/workflows/${file}`), [
        "workflow_call",
        "inputs",
      ]);
      for (const name of accepted.keys()) {
        if (
          name === "registry" ||
          (name === "install-core" && file.includes("private"))
        )
          continue;
        assert.deepEqual(
          inputDefaults(accepted.get(name)),
          inputDefaults(wrapper.get(name)),
          `${file} ${name}`,
        );
      }
    }
    const direct = caller
      .replace("release-npm-public.yml", "release-npm.yml")
      .replace("    with:\n", "    with:\n      registry: public\n");
    const passed = [...entries(direct, ["jobs", "release", "with"]).keys()];
    assert.deepEqual(
      passed.filter((name) => !accepted.has(name)),
      [],
    );
    assert.deepEqual(
      [...accepted]
        .filter(([, lines]) => lines.includes("required: true"))
        .map(([name]) => name)
        .filter((name) => !passed.includes(name)),
      [],
    );
  });

  for (const registry of ["public", "private"]) {
    registerWrapperTests(registry);
    registerDispatchTests(registry);
  }
});

test("no workflow declares or reads RELEASE_GITHUB_TOKEN, and each workflow that writes to the repository mints an app token", () => {
  const directory = new URL("../../.github/workflows/", import.meta.url);
  const workflows = listDirectory(directory).filter((name) =>
    name.endsWith(".yml"),
  );
  assert.deepEqual(
    workflows.filter((name) =>
      read(`../../.github/workflows/${name}`).includes("RELEASE_GITHUB_TOKEN"),
    ),
    [],
  );
  const minting = workflows.filter((name) =>
    /uses: actions\/create-github-app-token@[0-9a-f]{40} /.test(
      read(`../../.github/workflows/${name}`),
    ),
  );
  assert.deepEqual(minting, [
    "ci-renovate-sync.yml",
    "module-locks-refresh.yml",
    "module-locks-renovate.yml",
    "move-v2.yml",
    "next-sync.yml",
    "release-npm.yml",
    "renovate-sweep.yml",
    "template-demo-sync.yml",
    "verdict-conformance.yml",
  ]);
});

test("each release app token asks only the permissions its job uses", () => {
  const asked = (name: string): string[] => {
    const text = read(`../../.github/workflows/${name}`);
    const steps = text
      .split(/\n {6}- /)
      .filter((step) => /uses: actions\/create-github-app-token@/.test(step));
    assert.equal(steps.length, 1, name);
    return [
      ...(steps[0] ?? "").matchAll(/^ {10}(permission-[\w-]+: \S.*)$/gm),
    ].map(([, line]) => line ?? "");
  };
  assert.deepEqual(asked("release-npm.yml"), [
    "permission-contents: write",
    "permission-pull-requests: read",
  ]);
  assert.deepEqual(asked("next-sync.yml"), [
    "permission-contents: write",
    "permission-workflows: write",
  ]);
  assert.deepEqual(asked("module-locks-renovate.yml"), [
    "permission-contents: write",
  ]);
  assert.deepEqual(asked("module-locks-refresh.yml"), [
    "permission-contents: write",
    "permission-pull-requests: write",
    "permission-workflows: write",
  ]);
  assert.deepEqual(asked("move-v2.yml"), [
    "permission-contents: write",
    "permission-workflows: write",
  ]);
  assert.deepEqual(asked("template-demo-sync.yml"), [
    "permission-contents: write",
    "permission-pull-requests: write",
  ]);
  assert.deepEqual(asked("renovate-sweep.yml"), [
    "permission-checks: read",
    "permission-contents: write",
    "permission-pull-requests: write",
    "permission-statuses: read",
  ]);
  assert.deepEqual(asked("verdict-conformance.yml"), [
    "permission-contents: read",
  ]);
  assert.deepEqual(asked("ci-renovate-sync.yml"), [
    "permission-contents: write",
  ]);
});

describe("ci-renovate-sync.yml keeps the release app away from repository code", () => {
  const text = read("../../.github/workflows/ci-renovate-sync.yml");
  const start = text.indexOf("\n  push:\n");
  const next = text.slice(start + 1).search(/\n {2}[\w-]+:\n/);
  const push =
    next === -1 ? text.slice(start) : text.slice(start, start + 1 + next);
  const outside = text.replace(push, "");

  test("the token is scoped to the calling repository alone", () => {
    const token =
      push
        .split(/\n {6}- /)
        .find((step) =>
          step.includes("uses: actions/create-github-app-token@"),
        ) ?? "";
    assert.match(
      token,
      /^ {10}repositories: \$\{\{ github\.event\.repository\.name \}\}$/m,
    );
    assert.doesNotMatch(token, /^ {10}owner:/m);
  });

  test("only the push job reads the app secrets or the token it mints", () => {
    assert.notEqual(start, -1);
    assert.match(push, /secrets\.RELEASE_APP_PRIVATE_KEY/);
    assert.deepEqual(
      outside.match(/secrets\.|secrets\)|secrets: inherit|steps\.token\./g),
      null,
    );
  });

  test("the job that runs the repository's scripts only reads the repository, whatever its caller grants", () => {
    const job = outside.slice(outside.indexOf("\n  renovate-sync:\n"));
    assert.match(job, /pnpm run --silent --if-present sync/);
    assert.deepEqual(
      /^ {4}permissions:(.*)\n((?: {6}.*\n)*)/m.exec(job)?.slice(1),
      ["", "      contents: read\n"],
    );
  });

  test("the push job installs and runs nothing from the repository", () => {
    const steps = [...push.matchAll(/^ {6}- (.*)$/gm)].map(([, line]) => line);
    assert.deepEqual(steps, [
      "name: Require the release app secrets",
      "uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
      "uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2",
      "name: Apply the sync output",
      "name: Create the push token",
      "name: Commit the sync output",
      "name: Push the sync output with the app token",
    ]);
    assert.deepEqual(
      push.match(
        /(^|[;&|(]|\$\()[ \t]*(pnpm|npm|npx|yarn|bun|node|corepack|make|bash|sh|source|\.)[ \t]|\.\/[\w.-]/gm,
      ),
      null,
    );
    assert.equal(
      [...push.matchAll(/git (-c core\.hooksPath=\/dev\/null )?commit/g)].every(
        ([match]) => match.includes("hooksPath"),
      ),
      true,
    );
  });
});
