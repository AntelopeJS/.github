import { isBoolean, isList, isNumber, isObject, isText, textOf, type Json } from "../ci-metrics/json.ts";

/** Repositories whose default branch only Antony merges into: the sweep never arms auto-merge there, except on a branch of `QUEUED_BRANCHES`. */
export const HELD_REPOSITORIES: ReadonlySet<string> = new Set([
  "AntelopeJS/cloud",
  "AntelopeJS/k8s-gitops-infra",
  "AntelopeJS/antelope-hardening",
  "AntelopeJS/antelope-compliance",
]);

/** The branch of a held repository that has a merge queue its Renovate updates automerge into. */
const QUEUED_BRANCHES: ReadonlyMap<string, string> = new Map([["AntelopeJS/cloud", "develop"]]);

/** A pull request of a held repository is held unless its base is the repository's queued branch. */
function isHeld(repo: string, baseRef: string): boolean {
  return HELD_REPOSITORIES.has(repo) && QUEUED_BRANCHES.get(repo) !== baseRef;
}

/** The authors whose commits Renovate rebases away without losing anyone's work: itself and the Renovate sync. */
const BOT_AUTHORS: ReadonlySet<string> = new Set([
  "29139614+renovate[bot]@users.noreply.github.com",
  "41898282+github-actions[bot]@users.noreply.github.com",
]);

/** What Renovate writes in the body once someone else pushed to its branch. */
const FOREIGN_COMMIT_NOTES = ["does not recognize the last commit author", "custom changes will be lost"];

/** The sweep asks Renovate to rebase a pull request at most this often: Renovate builds a new head for each rebase. */
const REBASE_INTERVAL = 24 * 60 * 60 * 1000;

/** The sweep never queues a head again once the merge queue removed it this many times: it asks Renovate to rebuild it. */
const REMOVAL_LIMIT = 1;

/** A row of the updates table Renovate opens its body with, for a major update. */
const MAJOR_ROW = /^\|.*\| major \|/m;

/** What Renovate writes in the body when its config automerges the update. */
const AUTOMERGE_NOTE = "**Automerge**: Enabled.";

const UNTICKED_REBASE = "- [ ] <!-- rebase-check -->";
const TICKED_REBASE = "- [x] <!-- rebase-check -->";

/** The combined state of a head commit's checks. */
export type Checks = "green" | "red" | "pending";

/**
 * What last turned auto-merge off, read from the last auto-merge or merge-queue event: the queue removed the pull
 * request, closing it turned auto-merge off, nothing ever armed it, or anything else, such as a person.
 */
export type Disarm = "queue" | "close" | "never" | "other";

/** An open Renovate pull request, as the search of the sweep reads it. */
export interface RenovatePull {
  repo: string;
  number: number;
  headRef: string;
  baseRef: string;
  headSha: string;
  /** When its head was committed, in milliseconds since the epoch, or `null` when GitHub did not say. */
  headBuiltAt: number | null;
  /** Renovate's updates table lists a major update, which stays red until someone migrates it. */
  major: boolean;
  /** The base is the repository's default branch, and that branch has a merge queue. */
  queuedBase: boolean;
  draft: boolean;
  checks: Checks;
  autoMergeArmed: boolean;
  inQueue: boolean;
  conflicting: boolean;
  /** Renovate's body says its config automerges the update. */
  automerge: boolean;
  disarm: Disarm;
  /** How many times the merge queue removed the current head, counted up to `REMOVAL_LIMIT`. */
  headRemovals: number;
  /** The head commit is Renovate's or the Renovate sync's, and Renovate noted no one else's commit: a rebase loses nobody's change. */
  botOnly: boolean;
  /** Renovate's rebase checkbox: unticked, ticked and not yet handled, or absent from the body. */
  rebaseBox: "unticked" | "ticked" | "absent";
}

/** What the sweep does to a pull request. */
export type Move = "rearm" | "rebase" | "none";

function checksOf(state: string | null): Checks {
  if (state === "SUCCESS") return "green";
  if (state === "FAILURE" || state === "ERROR") return "red";
  return "pending";
}

function rebaseBoxOf(body: string): RenovatePull["rebaseBox"] {
  if (body.includes(UNTICKED_REBASE)) return "unticked";
  if (body.includes(TICKED_REBASE)) return "ticked";
  return "absent";
}

interface Repository {
  repo: string;
  defaultBranch: string | null;
  mergeQueue: boolean;
}

function parseRepository(raw: Json | undefined): Repository | null {
  if (!isObject(raw) || !isText(raw.nameWithOwner) || raw.isArchived !== false) return null;
  const defaultBranch = isObject(raw.defaultBranchRef) ? textOf(raw.defaultBranchRef.name) : null;
  return { repo: raw.nameWithOwner, defaultBranch, mergeQueue: isObject(raw.mergeQueue) };
}

const QUEUE_ACTOR = "github-merge-queue";

/** The `reasonCode` of the auto-merge disabled event GitHub records when a pull request is closed. */
const CLOSED_REASON = "closed";

const first = (connection: Json | undefined): Json | undefined =>
  isObject(connection) && isList(connection.nodes) ? connection.nodes[0] : undefined;

/** What last turned auto-merge off; a timeline GitHub did not answer counts as `other`, so it never arms auto-merge. */
function disarmOf(timeline: Json | undefined): Disarm {
  if (!isObject(timeline) || !isList(timeline.nodes)) return "other";
  const last = timeline.nodes[0];
  if (last === undefined) return "never";
  if (!isObject(last)) return "other";
  if (last.__typename === "RemovedFromMergeQueueEvent" && isObject(last.actor) && last.actor.login === QUEUE_ACTOR) return "queue";
  if (last.__typename === "AutoMergeDisabledEvent" && last.reasonCode === CLOSED_REASON) return "close";
  return "other";
}

/**
 * How many of the last `REMOVAL_LIMIT` queue removals came after the head committed at `committedAt`, or the limit when
 * that time is unknown, so an unknown head is never re-armed.
 */
function removalsSince(removals: Json | undefined, committedAt: string | null): number {
  if (committedAt === null || !isObject(removals) || !isList(removals.nodes)) return REMOVAL_LIMIT;
  const built = Date.parse(committedAt);
  return removals.nodes.filter((node) => isObject(node) && isText(node.createdAt) && Date.parse(node.createdAt) > built).length;
}

/** The head commit of a pull request node. */
interface Head {
  sha: string;
  committedAt: string | null;
  author: string | null;
  checks: Checks;
}

function parseHead(commits: Json | undefined): Head | null {
  const tip = first(commits);
  const commit = isObject(tip) && isObject(tip.commit) ? tip.commit : null;
  if (commit === null || !isText(commit.oid)) return null;
  return {
    sha: commit.oid,
    committedAt: textOf(commit.committedDate),
    author: isObject(commit.author) ? textOf(commit.author.email) : null,
    checks: checksOf(isObject(commit.statusCheckRollup) ? textOf(commit.statusCheckRollup.state) : null),
  };
}

/** A pull request node of the sweep's search, or `null` when it is not one from a `renovate/` branch of its own repository. */
export function parsePull(raw: Json): RenovatePull | null {
  if (!isObject(raw) || !isNumber(raw.number) || !isText(raw.headRefName) || !isText(raw.baseRefName) || !isText(raw.body)) return null;
  if (!raw.headRefName.startsWith("renovate/") || raw.isCrossRepository !== false) return null;
  const repository = parseRepository(raw.repository);
  if (repository === null) return null;
  const head = parseHead(raw.commits);
  if (head === null) return null;
  const body = raw.body;
  return {
    repo: repository.repo,
    number: raw.number,
    headRef: raw.headRefName,
    baseRef: raw.baseRefName,
    headSha: head.sha,
    headBuiltAt: head.committedAt === null ? null : Date.parse(head.committedAt),
    major: MAJOR_ROW.test(body.split("\n---\n")[0] ?? ""),
    queuedBase: QUEUED_BRANCHES.get(repository.repo) === raw.baseRefName || (repository.defaultBranch === raw.baseRefName && repository.mergeQueue),
    draft: isBoolean(raw.isDraft) && raw.isDraft,
    checks: head.checks,
    autoMergeArmed: isObject(raw.autoMergeRequest),
    inQueue: isBoolean(raw.isInMergeQueue) && raw.isInMergeQueue,
    conflicting: raw.mergeable === "CONFLICTING",
    automerge: body.includes(AUTOMERGE_NOTE),
    disarm: disarmOf(raw.timelineItems),
    headRemovals: removalsSince(raw.removals, head.committedAt),
    botOnly: head.author !== null && BOT_AUTHORS.has(head.author) && !FOREIGN_COMMIT_NOTES.some((note) => body.includes(note)),
    rebaseBox: rebaseBoxOf(body),
  };
}

/** The move for a green pull request: queue it, or have Renovate rebuild a head the queue removed. */
function greenMove(pull: RenovatePull): Move {
  const disarmed = pull.disarm !== "other" && !pull.autoMergeArmed && (pull.disarm !== "never" || pull.automerge);
  if (!pull.queuedBase || !disarmed) return "none";
  if (pull.headRemovals >= REMOVAL_LIMIT) return pull.botOnly && pull.rebaseBox === "unticked" ? "rebase" : "none";
  return pull.conflicting ? "none" : "rearm";
}

/**
 * The move for a pull request at `now`, in milliseconds since the epoch. `behind` tells whether its head lacks
 * commits of its base; the sweep calls it only for a red pull request of bot commits, not a major, whose rebase
 * checkbox is unticked and whose head is a day old.
 *
 * A green pull request gets auto-merge back when the queue removed it, when closing it turned auto-merge off, or,
 * when Renovate's body says it automerges, when nothing ever armed it, as long as the queue never removed its head.
 * A green one whose head the queue removed gets Renovate's rebase checkbox ticked instead, so Renovate rebuilds it,
 * its lockfile included, on the current base: the same head is never queued twice, since a head whose lockfile breaks
 * only in the merge group can only fail again. A red one
 * whose base moved since its head was built gets Renovate's rebase checkbox ticked, so Renovate rebases it on the newer
 * base and its checks run again. The rebase builds a new head, so the next request waits a day. A major gets no rebase:
 * its checks stay red until someone migrates it, so a rebase only spends a CI run.
 */
export function moveOf(pull: RenovatePull, behind: () => boolean, now: number): Move {
  if (pull.draft || pull.inQueue || isHeld(pull.repo, pull.baseRef)) return "none";
  if (pull.checks === "green") return greenMove(pull);
  const dayOld = pull.headBuiltAt !== null && now - pull.headBuiltAt >= REBASE_INTERVAL;
  if (pull.checks === "red" && !pull.major && pull.botOnly && pull.rebaseBox === "unticked" && dayOld && behind()) return "rebase";
  return "none";
}

/** The body with Renovate's rebase checkbox ticked. */
export function tickRebase(body: string): string {
  return body.replace(UNTICKED_REBASE, TICKED_REBASE);
}
