import { type Expected, mergeGroup, other, pullRequest } from "./harness.ts";
import { type Context, scope } from "./workflow.ts";

export const BASE = "<the checkout's base commit>";
export const nightly = scope("inputs", { nightly: "true" });

export interface ContractRow {
  name: string;
  github: (base: string) => Context;
  changed?: string[];
  vars?: Context;
  part?: string;
  expected: Expected;
}

export const contract: ContractRow[] = [
  {
    name: "draft PR",
    github: pullRequest("main", "feat/x", { draft: true }),
    expected: {
      tier: "fast",
      base: BASE,
      tests: "true",
      "test-base": BASE,
      work: "true",
    },
  },
  {
    name: "ready PR",
    github: pullRequest("main", "feat/x"),
    expected: {
      tier: "fast",
      base: BASE,
      tests: "true",
      "test-base": BASE,
      work: "true",
    },
  },
  {
    name: "docs-only PR, test leg",
    github: pullRequest("main", "docs/x"),
    changed: ["docs/guide.md"],
    part: "test",
    expected: {
      tier: "fast",
      base: BASE,
      tests: "false",
      "test-base": BASE,
      work: "false",
    },
  },
  {
    name: "docs-only PR, single leg",
    github: pullRequest("main", "docs/x"),
    changed: ["docs/guide.md"],
    expected: {
      tier: "fast",
      base: BASE,
      tests: "false",
      "test-base": BASE,
      work: "true",
    },
  },
  {
    name: "PR changing the root package.json",
    github: pullRequest("main", "feat/x"),
    changed: ["package.json"],
    expected: {
      tier: "full",
      base: BASE,
      tests: "true",
      "test-base": "",
      work: "true",
    },
  },
  {
    name: "PR changing a nested pnpm-lock.yaml",
    github: pullRequest("main", "feat/x"),
    changed: ["frontend/pnpm-lock.yaml"],
    expected: {
      tier: "full",
      base: BASE,
      tests: "true",
      "test-base": "",
      work: "true",
    },
  },
  {
    name: "PR changing a workflow",
    github: pullRequest("main", "feat/x"),
    changed: [".github/workflows/ci.yml"],
    expected: {
      tier: "full",
      base: BASE,
      tests: "true",
      "test-base": "",
      work: "true",
    },
  },
  {
    name: "PR changing a workflow whose name is not ASCII",
    github: pullRequest("main", "feat/x"),
    changed: [".github/workflows/déploiement.yml"],
    expected: {
      tier: "full",
      base: BASE,
      tests: "true",
      "test-base": "",
      work: "true",
    },
  },
  {
    name: "PR changing the root README.md only",
    github: pullRequest("main", "docs/x"),
    changed: ["README.md"],
    expected: {
      tier: "fast",
      base: BASE,
      tests: "false",
      "test-base": BASE,
      work: "true",
    },
  },
  {
    name: "PR labeled ci:full",
    github: pullRequest("main", "feat/x", { labels: ["bug", "ci:full"] }),
    expected: {
      tier: "full",
      base: BASE,
      tests: "true",
      "test-base": "",
      work: "true",
    },
  },
  {
    name: "PR in a repository whose CI_SELECTION is full",
    github: pullRequest("main", "feat/x"),
    vars: { CI_SELECTION: "full" },
    expected: {
      tier: "full",
      base: BASE,
      tests: "true",
      "test-base": "",
      work: "true",
    },
  },
  {
    name: "PR from next into main",
    github: pullRequest("main", "next"),
    expected: {
      tier: "fast",
      base: BASE,
      tests: "true",
      "test-base": BASE,
      work: "true",
    },
  },
  {
    name: "merge_group",
    github: mergeGroup,
    expected: {
      tier: "queue",
      base: BASE,
      tests: "true",
      "test-base": "",
      work: "true",
    },
  },
  {
    name: "push to main",
    github: other("push", "main"),
    expected: {
      tier: "none",
      base: "",
      tests: "false",
      "test-base": "",
      work: "false",
    },
  },
  {
    name: "push to next",
    github: other("push", "next"),
    expected: {
      tier: "full",
      base: "",
      tests: "true",
      "test-base": "",
      work: "true",
    },
  },
  {
    name: "schedule",
    github: other("schedule", "main"),
    expected: {
      tier: "nightly",
      base: "",
      tests: "true",
      "test-base": "",
      work: "true",
    },
  },
  {
    name: "workflow_dispatch",
    github: other("workflow_dispatch", "main"),
    expected: {
      tier: "full",
      base: "",
      tests: "true",
      "test-base": "",
      work: "true",
    },
  },
  {
    name: "workflow_dispatch with nightly",
    github: () => ({ ...other("workflow_dispatch", "fix/x")(), ...nightly }),
    expected: {
      tier: "nightly",
      base: "",
      tests: "true",
      "test-base": "",
      work: "true",
    },
  },
  {
    name: "PR from a caller that forwards nightly",
    github: (base) => ({ ...pullRequest("main", "feat/x")(base), ...nightly }),
    expected: {
      tier: "fast",
      base: BASE,
      tests: "true",
      "test-base": BASE,
      work: "true",
    },
  },
];

export const withBase = (expected: Expected, base: string): Expected => ({
  ...expected,
  base: expected.base === BASE ? base : expected.base,
  "test-base": expected["test-base"] === BASE ? base : expected["test-base"],
});
