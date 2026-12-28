import {
  isBoolean,
  isList,
  isNumber,
  isObject,
  isText,
  textOf,
  type Json,
} from "../ci-metrics/json.ts";

/** Repositories whose default branch only Antony merges into: the sweep never arms auto-merge there, except on a branch of `QUEUED_BRANCHES`. */
const HELD_REPOSITORIES: ReadonlySet<string> = new Set([
  "AntelopeJS/cloud",
  "AntelopeJS/k8s-gitops-infra",
  "AntelopeJS/antelope-hardening",
  "AntelopeJS/antelope-compliance",
]);

/** The branch of a held repository that has a merge queue its Renovate updates automerge into. */
const QUEUED_BRANCHES: ReadonlyMap<string, string> = new Map([
  ["AntelopeJS/cloud", "develop"],
]);

/** A pull request of a held repository is held unless its base is the repository's queued branch. */
export function isHeld(repo: string, baseRef: string): boolean {
  return HELD_REPOSITORIES.has(repo) && QUEUED_BRANCHES.get(repo) !== baseRef;
}

/** The authors whose commits Renovate rebases away without losing anyone's work: itself and the Renovate sync. */
const BOT_AUTHORS: ReadonlySet<string> = new Set([
  "29139614+renovate[bot]@users.noreply.github.com",
  "41898282+github-actions[bot]@users.noreply.github.com",
]);

/** Who commits a bot's commit: the bot, or GitHub for one Renovate makes through its API. A person who amends it commits it anew. */
const BOT_COMMITTERS: ReadonlySet<string> = new Set([
  ...BOT_AUTHORS,
  "noreply@github.com",
]);

/** What Renovate writes in the body once someone else pushed to its branch. */
const FOREIGN_COMMIT_NOTES = [
  "does not recognize the last commit author",
  "custom changes will be lost",
];

/** The sweep asks Renovate to rebase a pull request at most this often: Renovate builds a new head for each rebase. */
const REBASE_INTERVAL = 24 * 60 * 60 * 1000;

/** The sweep never queues a head again once the merge queue removed it this many times. */
const REMOVAL_LIMIT = 1;

/** The label the sweep keeps on a pull request whose head the merge queue removed, until a new commit lands on it. */
export const EJECTED_LABEL = "merge-queue-ejected";

/** What the label tells a reader, as its description in each repository. */
export const EJECTED_LABEL_DESCRIPTION =
  "The merge queue removed this head. The Renovate sweep has it rebased once a day old and behind.";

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
  /** How many of the last removals by the merge queue came after the current head was committed. */
  headRemovals: number;
  /** It carries `EJECTED_LABEL`. */
  labelled: boolean;
  /** Every commit is Renovate's or the Renovate sync's, and Renovate noted no one else's commit: a rebase loses nobody's change. */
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
  if (!isObject(raw) || !isText(raw.nameWithOwner) || raw.isArchived !== false)
    return null;
  const defaultBranch = isObject(raw.defaultBranchRef)
    ? textOf(raw.defaultBranchRef.name)
    : null;
  return {
    repo: raw.nameWithOwner,
    defaultBranch,
    mergeQueue: isObject(raw.mergeQueue),
  };
}

const QUEUE_ACTOR = "github-merge-queue";

/** The `reasonCode` of the auto-merge disabled event GitHub records when a pull request is closed. */
const CLOSED_REASON = "closed";

const first = (connection: Json | undefined): Json | undefined =>
  isObject(connection) && isList(connection.nodes)
    ? connection.nodes[0]
    : undefined;

/** What last turned auto-merge off; a timeline GitHub did not answer counts as `other`, so it never arms auto-merge. */
function disarmOf(timeline: Json | undefined): Disarm {
  if (!isObject(timeline) || !isList(timeline.nodes)) return "other";
  const last = timeline.nodes[0];
  if (last === undefined) return "never";
  if (!isObject(last)) return "other";
  if (
    last.__typename === "RemovedFromMergeQueueEvent" &&
    isObject(last.actor) &&
    last.actor.login === QUEUE_ACTOR
  )
    return "queue";
  if (
    last.__typename === "AutoMergeDisabledEvent" &&
    last.reasonCode === CLOSED_REASON
  )
    return "close";
  return "other";
}

/**
 * How many of the last removals by the merge queue came after the head committed at `committedAt`, or `REMOVAL_LIMIT`
 * when that time is unknown, so an unknown head is never re-armed. A person who dequeued it removed nothing here.
 */
function removalsSince(
  removals: Json | undefined,
  committedAt: string | null,
): number {
  if (committedAt === null || !isObject(removals) || !isList(removals.nodes))
    return REMOVAL_LIMIT;
  const built = Date.parse(committedAt);
  return removals.nodes.filter(
    (node) =>
      isObject(node) &&
      isText(node.createdAt) &&
      Date.parse(node.createdAt) > built &&
      isObject(node.actor) &&
      node.actor.login === QUEUE_ACTOR,
  ).length;
}

function hasLabel(labels: Json | undefined, name: string): boolean {
  return (
    isObject(labels) &&
    isList(labels.nodes) &&
    labels.nodes.some((node) => isObject(node) && node.name === name)
  );
}

/** The head commit of a pull request node. */
interface Head {
  sha: string;
  committedAt: string | null;
  checks: Checks;
}

function parseHead(commits: Json | undefined): Head | null {
  const tip = first(commits);
  const commit = isObject(tip) && isObject(tip.commit) ? tip.commit : null;
  if (commit === null || !isText(commit.oid)) return null;
  return {
    sha: commit.oid,
    committedAt: textOf(commit.committedDate),
    checks: checksOf(
      isObject(commit.statusCheckRollup)
        ? textOf(commit.statusCheckRollup.state)
        : null,
    ),
  };
}

const emailOf = (person: Json | undefined): string =>
  isObject(person) && isText(person.email) ? person.email : "";

/** Whether a bot of `BOT_AUTHORS` wrote each commit and nobody amended it; one GitHub did not answer counts as someone else's. */
function onlyBots(commits: Json | undefined): boolean {
  return (
    isObject(commits) &&
    isList(commits.nodes) &&
    commits.nodes.every(
      (node) =>
        isObject(node) &&
        isObject(node.commit) &&
        BOT_AUTHORS.has(emailOf(node.commit.author)) &&
        BOT_COMMITTERS.has(emailOf(node.commit.committer)),
    )
  );
}

/** A pull request node of the sweep's search, or `null` when it is not one from a `renovate/` branch of its own repository. */
export function parsePull(raw: Json): RenovatePull | null {
  if (
    !isObject(raw) ||
    !isNumber(raw.number) ||
    !isText(raw.headRefName) ||
    !isText(raw.baseRefName) ||
    !isText(raw.body)
  )
    return null;
  if (
    !raw.headRefName.startsWith("renovate/") ||
    raw.isCrossRepository !== false
  )
    return null;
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
    headBuiltAt:
      head.committedAt === null ? null : Date.parse(head.committedAt),
    major: MAJOR_ROW.test(body.split("\n---\n")[0] ?? ""),
    queuedBase:
      QUEUED_BRANCHES.get(repository.repo) === raw.baseRefName ||
      (repository.defaultBranch === raw.baseRefName && repository.mergeQueue),
    draft: isBoolean(raw.isDraft) && raw.isDraft,
    checks: head.checks,
    autoMergeArmed: isObject(raw.autoMergeRequest),
    inQueue: isBoolean(raw.isInMergeQueue) && raw.isInMergeQueue,
    conflicting: raw.mergeable === "CONFLICTING",
    automerge: body.includes(AUTOMERGE_NOTE),
    disarm: disarmOf(raw.timelineItems),
    headRemovals: removalsSince(raw.removals, head.committedAt),
    labelled: hasLabel(raw.labels, EJECTED_LABEL),
    botOnly:
      onlyBots(raw.authors) &&
      !FOREIGN_COMMIT_NOTES.some((note) => body.includes(note)),
    rebaseBox: rebaseBoxOf(body),
  };
}

/** The queue removed the current head: it stays out of the queue, and carries `EJECTED_LABEL`, until a new commit lands. */
export function isEjected(pull: RenovatePull): boolean {
  return pull.headRemovals >= REMOVAL_LIMIT && !isHeld(pull.repo, pull.baseRef);
}

/** The move for a green pull request without conflict whose head the queue never removed: queue it. */
function greenMove(pull: RenovatePull): Move {
  const disarmed =
    pull.disarm !== "other" &&
    !pull.autoMergeArmed &&
    (pull.disarm !== "never" || pull.automerge);
  return pull.queuedBase && disarmed ? "rearm" : "none";
}

/**
 * The move for a pull request at `now`, in milliseconds since the epoch. `behind` tells whether its head lacks
 * commits of its base; the sweep calls it only for a red, conflicting or ejected pull request of bot commits, not a
 * major, whose rebase checkbox is unticked and whose head is a day old.
 *
 * A green pull request gets auto-merge back when the queue removed it, when closing it turned auto-merge off, or,
 * when Renovate's body says it automerges, when nothing ever armed it, as long as the queue never removed its head.
 * A head the queue removed is never queued again: Renovate's automerge check queued dms#1374's head 24 times. A red
 * one, or a green one that conflicts with its base or whose head the queue removed, gets Renovate's rebase checkbox
 * ticked once its base moved since its head was built, so Renovate rebuilds it on the newer base, lockfile included,
 * and its checks run again. On the same base the tick rebuilt the same tree, so the queue took and removed
 * AntelopeJS/api#203 each hour. The rebase builds a new head, so the next request waits a day. A major gets no
 * rebase: its checks stay red until someone migrates it, so a rebase only spends a CI run.
 */
export function moveOf(
  pull: RenovatePull,
  behind: () => boolean,
  now: number,
): Move {
  if (pull.draft || pull.inQueue || isHeld(pull.repo, pull.baseRef))
    return "none";
  const ejected = isEjected(pull);
  if (pull.checks === "green" && !ejected && !pull.conflicting)
    return greenMove(pull);
  const dayOld =
    pull.headBuiltAt !== null && now - pull.headBuiltAt >= REBASE_INTERVAL;
  if (
    pull.checks !== "pending" &&
    !pull.major &&
    pull.botOnly &&
    pull.rebaseBox === "unticked" &&
    dayOld &&
    behind()
  )
    return "rebase";
  return "none";
}

/** The body with Renovate's rebase checkbox ticked. */
export function tickRebase(body: string): string {
  return body.replace(UNTICKED_REBASE, TICKED_REBASE);
}
