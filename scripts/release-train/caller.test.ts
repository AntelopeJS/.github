import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parse } from "yaml";
import {
  isObject,
  isText,
  parseJson,
  type Json,
  type JsonObject,
} from "../ci-metrics/json.ts";
import { dispatches, dms, fakeSystem, interfaceDatabase } from "./fixtures.ts";
import { main } from "./train.ts";
import { listDirectory, readText } from "./helpers/read.ts";
import {
  evaluate,
  interpolate,
  root,
  runStep,
  stepOf,
  text as release,
  workflowText,
} from "./workflows-helpers.ts";

const caller = readText(
  new URL("../../workflow-templates/npm-release.yml", import.meta.url),
);

function section(text: string, path: readonly string[]): JsonObject {
  let node: Json | undefined = parseJson(JSON.stringify(parse(text)));
  for (const key of path) {
    assert.ok(isObject(node), `no ${path.join(".")}`);
    node = node[key];
  }
  assert.ok(isObject(node), `no ${path.join(".")}`);
  return node;
}

const declared = Object.keys(
  section(caller, ["on", "workflow_dispatch", "inputs"]),
);

function wrapperOf(registry: string) {
  const file = `release-npm-${registry}.yml`;
  const entry = workflowText(file);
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
    const accepted = section(entry, ["on", "workflow_call", "inputs"]);
    const passed = Object.keys(section(job, ["jobs", "release", "with"]));
    assert.deepEqual(
      passed.filter((name) => !Object.hasOwn(accepted, name)),
      [],
    );
    const required = Object.entries(accepted)
      .filter(([, spec]) => isObject(spec) && spec.required === true)
      .map(([name]) => name);
    assert.deepEqual(
      required.filter((name) => !passed.includes(name)),
      [],
    );
    const declaredSecrets = section(entry, ["on", "workflow_call", "secrets"]);
    assert.deepEqual(
      Object.entries(declaredSecrets).filter(
        ([, spec]) => isObject(spec) && spec.required === true,
      ),
      [],
    );
    const passedSecrets = section(job, ["jobs", "release", "secrets"]);
    assert.deepEqual(
      Object.keys(passedSecrets).sort(),
      Object.keys(declaredSecrets).sort(),
      `the caller forwards every secret ${file} declares`,
    );
    for (const [name, value] of Object.entries(passedSecrets))
      assert.equal(value, `\${{ secrets.${name} }}`);
    const granted = section(job, ["permissions"]);
    for (const [scope, level] of Object.entries(
      section(entry, ["jobs", "release", "permissions"]),
    )) {
      const grant = granted[scope];
      assert.ok(
        level === "read"
          ? grant === "read" || grant === "write"
          : grant === level,
        `${file} asks ${scope}: ${JSON.stringify(level)}, the caller grants ${JSON.stringify(grant)}`,
      );
    }
  });

  test(`${file} forwards every input but integration-branch and every secret to release-npm.yml, and names its registry`, () => {
    const forwarded = section(entry, ["jobs", "release", "with"]);
    assert.deepEqual(
      Object.keys(forwarded).sort(),
      Object.keys(section(release, ["on", "workflow_call", "inputs"])).sort(),
    );
    assert.equal(forwarded.registry, registry);
    const declaredInputs = section(entry, ["on", "workflow_call", "inputs"]);
    assert.deepEqual(
      Object.keys(declaredInputs).filter(
        (name) => !Object.hasOwn(forwarded, name),
      ),
      ["integration-branch"],
    );
    const integration = declaredInputs["integration-branch"];
    assert.equal(
      isObject(integration) && integration.default !== undefined,
      false,
    );
    for (const name of Object.keys(declaredInputs))
      if (Object.hasOwn(forwarded, name))
        assert.equal(forwarded[name], `\${{ inputs.${name} }}`);
    const secrets = section(entry, ["jobs", "release", "secrets"]);
    assert.deepEqual(
      Object.keys(secrets),
      Object.keys(section(entry, ["on", "workflow_call", "secrets"])),
    );
    for (const [name, value] of Object.entries(secrets))
      assert.equal(value, `\${{ secrets.${name} }}`);
  });
}

function registerDispatchTests(registry: string): void {
  const { file, entry, job } = wrapperOf(registry);

  test(`${file} resolves the caller's preview and stable dispatches without any other input`, () => {
    const accepted = section(entry, ["on", "workflow_call", "inputs"]);
    const wired = section(job, ["jobs", "release", "with"]);
    const forwarded = section(entry, ["jobs", "release", "with"]);
    const stepEnv = section(
      `env:\n${stepOf(release, "Resolve release mode").split("\n        env:\n")[1]?.split("\n        run:")[0] ?? ""}`,
      ["env"],
    );
    const resolve = (
      event: string,
      ref: string,
      dispatched: Record<string, string | boolean>,
      pullRequest = "",
    ) => {
      const callerInputs = {
        ...Object.fromEntries(declared.map((name) => [name, ""])),
        ...dispatched,
      };
      const wrapperInputs: Record<string, Json | undefined> = {};
      for (const [name, spec] of Object.entries(accepted)) {
        const wire = wired[name];
        if (isText(wire)) {
          wrapperInputs[name] = evaluate(wire, { inputs: callerInputs });
        } else {
          wrapperInputs[name] =
            isObject(spec) && spec.default !== undefined ? spec.default : "";
        }
      }
      const releaseInputs = Object.fromEntries(
        Object.entries(forwarded).map(([name, value]) => [
          name,
          isText(value) && value.startsWith("${{")
            ? evaluate(value, { inputs: wrapperInputs })
            : value,
        ]),
      );
      const github = {
        event: {
          repository: { default_branch: "main" },
          pull_request: { number: pullRequest },
        },
      };
      const env = Object.fromEntries(
        Object.entries(stepEnv).map(([name, value]) => {
          assert.ok(isText(value));
          return [name, interpolate(value, { github, inputs: releaseInputs })];
        }),
      );
      const result = runStep(release, "Resolve release mode", root, {
        GITHUB_EVENT_NAME: event,
        GITHUB_REF: ref,
        ...env,
      });
      return [result.status, result.outputs, result.stderr];
    };
    assert.equal(
      Object.hasOwn(section(caller, ["on"]), "push"),
      false,
      "the frozen caller publishes nothing on a push",
    );
    const dispatched = {
      "release-version": "0.5.0",
      "release-commit": "a".repeat(40),
      "dependency-ranges": "{}",
      preview: false,
    };
    assert.deepEqual(Object.keys(dispatched), declared);
    assert.deepEqual(
      resolve("workflow_dispatch", "refs/heads/main", dispatched),
      [0, "mode=stable\n", ""],
    );
    assert.deepEqual(
      resolve("workflow_dispatch", "refs/heads/main", { preview: true }),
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
    const accepted = section(release, ["on", "workflow_call", "inputs"]);
    assert.deepEqual(
      Object.entries(accepted)
        .filter(([, spec]) => isObject(spec) && spec.required === true)
        .map(([name]) => name),
      ["registry"],
    );
    assert.equal(Object.hasOwn(accepted, "integration-branch"), false);
    const inputDefaults = (spec: Json | undefined) =>
      isObject(spec) ? { default: spec.default, type: spec.type } : undefined;
    for (const file of ["release-npm-public.yml", "release-npm-private.yml"]) {
      const wrapper = section(workflowText(file), [
        "on",
        "workflow_call",
        "inputs",
      ]);
      for (const name of Object.keys(accepted)) {
        if (
          name === "registry" ||
          (name === "install-core" && file.includes("private"))
        )
          continue;
        assert.deepEqual(
          inputDefaults(accepted[name]),
          inputDefaults(wrapper[name]),
          `${file} ${name}`,
        );
      }
    }
    const direct = caller
      .replace("release-npm-public.yml", "release-npm.yml")
      .replace("    with:\n", "    with:\n      registry: public\n");
    const passed = Object.keys(section(direct, ["jobs", "release", "with"]));
    assert.deepEqual(
      passed.filter((name) => !Object.hasOwn(accepted, name)),
      [],
    );
  });

  for (const registry of ["public", "private"]) {
    registerWrapperTests(registry);
    registerDispatchTests(registry);
  }
});

test("no workflow reads RELEASE_GITHUB_TOKEN, and each token-minting workflow pins the action and asks only the permissions its job uses", () => {
  const workflows = listDirectory(
    new URL("../../.github/workflows/", import.meta.url),
  ).filter((name) => name.endsWith(".yml"));
  assert.deepEqual(
    workflows.filter((name) =>
      workflowText(name).includes("RELEASE_GITHUB_TOKEN"),
    ),
    [],
  );
  const expectedPermissions = {
    "ci-renovate-sync.yml": ["permission-contents: write"],
    "module-locks-refresh.yml": [
      "permission-contents: write",
      "permission-pull-requests: write",
      "permission-workflows: write",
    ],
    "module-locks-renovate.yml": ["permission-contents: write"],
    "move-v2.yml": [
      "permission-contents: write",
      "permission-workflows: write",
    ],
    "next-sync.yml": [
      "permission-contents: write",
      "permission-workflows: write",
    ],
    "release-npm.yml": [
      "permission-contents: write",
      "permission-pull-requests: read",
    ],
    "renovate-sweep.yml": [
      "permission-checks: read",
      "permission-contents: write",
      "permission-pull-requests: write",
      "permission-statuses: read",
    ],
    "template-demo-sync.yml": [
      "permission-contents: write",
      "permission-pull-requests: write",
    ],
    "verdict-conformance.yml": ["permission-contents: read"],
  };
  const minting = workflows.filter((name) =>
    workflowText(name).includes("uses: actions/create-github-app-token@"),
  );
  assert.deepEqual(minting, Object.keys(expectedPermissions));
  for (const [name, expected] of Object.entries(expectedPermissions)) {
    const text = workflowText(name);
    const steps = text
      .split(/\n {6}- /)
      .filter((step) => /uses: actions\/create-github-app-token@/.test(step));
    assert.equal(steps.length, 1, name);
    assert.match(
      steps[0] ?? "",
      /uses: actions\/create-github-app-token@[0-9a-f]{40} /,
      `${name} pins actions/create-github-app-token to a commit SHA`,
    );
    assert.deepEqual(
      [...(steps[0] ?? "").matchAll(/^ {10}(permission-[\w-]+: \S.*)$/gm)].map(
        ([, line]) => line ?? "",
      ),
      expected,
      name,
    );
  }
});

describe("ci-renovate-sync.yml keeps the release app away from repository code", () => {
  const text = workflowText("ci-renovate-sync.yml");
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
