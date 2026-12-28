import assert from "node:assert/strict";
import type { Json } from "../../ci-metrics/json.ts";
import { parsePull, type RenovatePull } from "../renovate-sweep.ts";

export const BODY =
  "Update rimraf.\n\n---\n\n🚦 **Automerge**: Enabled.\n\n - [ ] <!-- rebase-check -->If you want to rebase/retry this PR, check this box\n";

/** The last auto-merge or merge-queue event of a pull request, as the search reads it. */
export interface Last {
  type: string;
  by?: string;
  reasonCode?: string;
}

export interface Node {
  repo?: string;
  rollup?: string | null;
  autoMerge?: boolean;
  inQueue?: boolean;
  mergeable?: string;
  last?: Last | null;
  body?: string;
  mergeQueue?: boolean;
  base?: string;
  draft?: boolean;
  head?: string;
  fork?: boolean;
  author?: string;
  /** The author of each commit, oldest first, the head's alone unless set. */
  authors?: string[];
  /** Who committed each commit, unless set the author, or GitHub for a commit of Renovate. */
  committer?: string;
  /** When the head was committed, `HEAD_AT` unless set. */
  builtAt?: string;
  removals?: string[];
  /** Who removed it from the queue each time, the merge queue unless set. */
  removedBy?: string;
  labels?: string[];
  /** GitHub answered `timelineItems` as null, as it does beside an error on that field. */
  unreadTimeline?: boolean;
}

export const RENOVATE = "29139614+renovate[bot]@users.noreply.github.com";
export const HEAD_AT = "2026-11-20T15:42:14Z";
export const QUEUE_REMOVAL = "2026-11-20T15:42:34Z";
export const QUEUE_REMOVED: Last = {
  type: "RemovedFromMergeQueueEvent",
  by: "github-merge-queue",
};
/** What GitHub records when closing a pull request turns its auto-merge off, as on AntelopeJS/brevo-private#64. */
export const CLOSED: Last = {
  type: "AutoMergeDisabledEvent",
  reasonCode: "closed",
};

export function lastEvent(last: Last | null | undefined): Json[] {
  if (last === null) return [];
  const { type, by, reasonCode } = last ?? QUEUE_REMOVED;
  return [
    {
      __typename: type,
      ...(by !== undefined && { actor: { login: by } }),
      ...(reasonCode !== undefined && { reasonCode }),
    },
  ];
}
/** The sweep's clock in the tests of `moveOf`, a week after the head was built. */
export const NOW = Date.parse("2026-11-27T15:42:14Z");
export const HOUR = 60 * 60 * 1000;
/**
 * On AntelopeJS/api#203 on 2026-12-10, Renovate rebuilt the same tree on the same base two minutes after a sweep acted
 * on it, armed auto-merge on its push, and GitHub queued the new head at once.
 */
export const RENOVATE_REBUILD = 2 * 60 * 1000;
/** The queue removed each of those heads on a failed check 75 seconds after it took it. */
export const QUEUE_FAILURE = 75 * 1000;

const authorsOf = (scene: Node): Json => ({
  nodes: (scene.authors ?? [scene.author ?? RENOVATE]).map((email) => ({
    commit: {
      author: { email },
      committer: {
        email:
          scene.committer ??
          (email === RENOVATE ? "noreply@github.com" : email),
      },
    },
  })),
});

/** A search node shaped as GitHub's GraphQL API answered for AntelopeJS/brevo-private#49 on 2026-11-27. */
export function node(scene: Node = {}): Json {
  return {
    number: 49,
    isDraft: scene.draft ?? false,
    headRefName: scene.head ?? "renovate/antelopejs-packages",
    baseRefName: scene.base ?? "main",
    isCrossRepository: scene.fork ?? false,
    isInMergeQueue: scene.inQueue ?? false,
    mergeable: scene.mergeable ?? "MERGEABLE",
    body: scene.body ?? BODY,
    autoMergeRequest:
      scene.autoMerge === true ? { enabledAt: "2026-11-27T00:24:04Z" } : null,
    labels: { nodes: (scene.labels ?? []).map((name) => ({ name })) },
    repository: {
      nameWithOwner: scene.repo ?? "AntelopeJS/brevo-private",
      isArchived: false,
      defaultBranchRef: { name: "main" },
      mergeQueue: scene.mergeQueue === false ? null : { id: "MQ_1" },
    },
    commits: {
      nodes: [
        {
          commit: {
            oid: "a".repeat(40),
            committedDate: scene.builtAt ?? HEAD_AT,
            author: { email: scene.author ?? RENOVATE },
            statusCheckRollup:
              scene.rollup === null
                ? null
                : { state: scene.rollup ?? "SUCCESS" },
          },
        },
      ],
    },
    authors: authorsOf(scene),
    removals: {
      nodes: (scene.removals ?? []).map((at) => ({
        createdAt: at,
        actor: { login: scene.removedBy ?? "github-merge-queue" },
      })),
    },
    timelineItems:
      scene.unreadTimeline === true ? null : { nodes: lastEvent(scene.last) },
  };
}

export function pull(scene: Node = {}): RenovatePull {
  const parsed = parsePull(node(scene));
  assert.notEqual(parsed, null);
  // SAFETY: the assertion above fails the test when parsePull answered null.
  return parsed as RenovatePull;
}

export const behind = () => true;
export const current = () => false;
