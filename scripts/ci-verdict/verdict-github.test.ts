import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { pageOf } from "./github.ts";

describe("the GraphQL answer", () => {
  const rule = (type: string, contexts: string[]) => ({
    type,
    repositoryRuleset: { name: "Required CI", databaseId: 7 },
    parameters:
      type === "REQUIRED_STATUS_CHECKS"
        ? { requiredStatusChecks: contexts.map((context) => ({ context })) }
        : {},
  });
  const answer = (hasNextPage: boolean) => ({
    data: {
      organization: {
        repositories: {
          pageInfo: { hasNextPage, endCursor: "cursor" },
          nodes: [
            {
              name: "api",
              workflow: { text: "jobs: {}" },
              defaultBranchRef: {
                rules: {
                  nodes: [
                    rule("MERGE_QUEUE", []),
                    rule("REQUIRED_STATUS_CHECKS", [
                      "ci / checks",
                      "hub-build",
                    ]),
                  ],
                },
              },
            },
            {
              name: "infra",
              workflow: null,
              defaultBranchRef: {
                rules: { nodes: [rule("REQUIRED_STATUS_CHECKS", ["schema"])] },
              },
            },
          ],
        },
      },
    },
  });

  test("keeps the repositories with a ci.yml and the checks their default branch requires", () => {
    assert.deepEqual(pageOf(answer(false)), {
      repositories: [
        {
          name: "api",
          workflow: "jobs: {}",
          required: [
            {
              context: "ci / checks",
              ruleset: `the ruleset "Required CI" (7)`,
            },
            { context: "hub-build", ruleset: `the ruleset "Required CI" (7)` },
          ],
        },
      ],
      next: undefined,
    });
    assert.equal(pageOf(answer(true)).next, "cursor");
  });

  test("fails on an answer with errors", () => {
    assert.throws(() => pageOf({ errors: [{ message: "denied" }] }), /denied/);
  });
});
