import { execFileSync, spawnSync } from "node:child_process";
import {
  isList,
  isNumber,
  isObject,
  isText,
  parseJson,
  type Json,
} from "../ci-metrics/json.ts";
import {
  EJECTED_LABEL,
  EJECTED_LABEL_DESCRIPTION,
  isEjected,
  isHeld,
  moveOf,
  parsePull,
  tickRebase,
  type Disarm,
  type RenovatePull,
} from "./renovate-sweep.ts";

const usage = `usage: node scripts/module-locks/renovate-sweep-main.ts <organisation> [--dry-run]

Re-arms auto-merge on each green Renovate pull request of the organisation that the merge queue removed, that closing
turned auto-merge off on, or that nothing ever armed while its body says Renovate automerges it, unless the queue removed
its head: that one gets the merge-queue-ejected label instead, which goes once a new commit lands. Ticks Renovate's rebase
checkbox on each red, conflicting or ejected one, not a major, whose base moved since its head was built a day or more ago.
Prints one Markdown line per move; --dry-run prints them without making them.
`;

const SEARCH = `query($search: String!, $cursor: String) {
  search(query: $search, type: ISSUE, first: 20, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number isDraft headRefName baseRefName isCrossRepository isInMergeQueue mergeable body
        autoMergeRequest { enabledAt }
        labels(first: 20) { nodes { name } }
        repository { nameWithOwner isArchived defaultBranchRef { name } mergeQueue { id } }
        commits(last: 1) { nodes { commit { oid committedDate statusCheckRollup { state } } } }
        authors: commits(last: 100) { nodes { commit { author { email } committer { email } } } }
        removals: timelineItems(last: 3, itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT]) { nodes { ... on RemovedFromMergeQueueEvent { createdAt actor { login } } } }
        timelineItems(last: 1, itemTypes: [ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT, AUTO_MERGE_ENABLED_EVENT, AUTO_MERGE_DISABLED_EVENT]) {
          nodes { __typename ... on RemovedFromMergeQueueEvent { actor { login } } ... on AutoMergeDisabledEvent { reasonCode } }
        }
      }
    }
  }
}`;

/** Room for any page of Renovate bodies, each up to 65536 characters, where Node's default of 1 MiB cut a page of 50. */
const MAX_ANSWER = 64 * 1024 * 1024;
const ATTEMPTS = 3;

const gh = (args: string[], input?: string): string =>
  execFileSync("gh", args, { encoding: "utf8", input, maxBuffer: MAX_ANSWER });

/** The JSON of an answer of `gh`, or `undefined` when it is not JSON. */
function parseAnswer(text: string): Json | undefined {
  try {
    return parseJson(text);
  } catch {
    return undefined;
  }
}

/** The first line the texts hold, cut to 200 characters, since a cut JSON answer is one line of a megabyte. */
const firstLine = (...texts: string[]): string =>
  (
    texts
      .flatMap((text) => text.split("\n"))
      .find((line) => line.trim() !== "") ?? "nothing"
  ).slice(0, 200);

/** An error of a search page. */
interface PageError {
  /** Its path points into `search.nodes`, at a pull request the sweep leaves to a person. */
  held: boolean;
  /** It forbids only the check rollup of that pull request, as for a token without Checks and Commit statuses read. */
  checksOnly: boolean;
  line: string;
}

/** Each error of a search page. A field the token may not read comes back null with such an error, and `gh` then exits nonzero. */
function pageErrors(answer: Json, nodes: Json[]): PageError[] {
  if (!isObject(answer) || !isList(answer.errors)) return [];
  return answer.errors.map((entry) => {
    const path = isObject(entry) && isList(entry.path) ? entry.path : [];
    const index =
      path[0] === "search" && path[1] === "nodes" ? path[2] : undefined;
    const node = isNumber(index) ? nodes[index] : undefined;
    const pull =
      isObject(node) &&
      isNumber(node.number) &&
      isObject(node.repository) &&
      isText(node.repository.nameWithOwner)
        ? {
            repo: node.repository.nameWithOwner,
            number: node.number,
            baseRef: isText(node.baseRefName) ? node.baseRefName : "",
          }
        : null;
    const where =
      path
        .map((part) => (isText(part) || isNumber(part) ? String(part) : "?"))
        .join(".") || "?";
    const message =
      isObject(entry) && isText(entry.message)
        ? entry.message
        : "unknown error";
    const line =
      pull === null
        ? `${where}: ${message}`
        : `${pull.repo}#${pull.number}: ${where}: ${message}`;
    return {
      held: pull !== null && isHeld(pull.repo, pull.baseRef),
      checksOnly:
        pull !== null &&
        isObject(entry) &&
        entry.type === "FORBIDDEN" &&
        path.at(-1) === "statusCheckRollup",
      line,
    };
  });
}

/** The answer of a GraphQL query, asked up to three times while GitHub answers something that is not JSON. */
function graphql(args: string[]): Json {
  let last = "nothing";
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const result = spawnSync("gh", ["api", "graphql", ...args], {
      encoding: "utf8",
      maxBuffer: MAX_ANSWER,
    });
    const answer =
      result.error === undefined ? parseAnswer(result.stdout) : undefined;
    if (answer !== undefined) return answer;
    last = firstLine(result.error?.message ?? "", result.stdout, result.stderr);
  }
  throw new Error(
    `gh api graphql answered no JSON ${ATTEMPTS} times; the last answer: ${last}`,
  );
}

/** The pull requests of the search, and one line per error that hid some of their fields, outside held repositories. */
interface Search {
  pulls: RenovatePull[];
  /** Pull requests whose checks the token may not read: each is left alone, and the sweep still succeeds. */
  unreadable: string[];
  errors: string[];
}

function searchPulls(org: string): Search {
  const pulls: RenovatePull[] = [];
  const unreadable: string[] = [];
  const errors: string[] = [];
  let cursor: string | null = null;
  do {
    const args = [
      "-f",
      `query=${SEARCH}`,
      "-f",
      `search=org:${org} is:pr is:open archived:false author:app/renovate`,
    ];
    if (cursor !== null) args.push("-f", `cursor=${cursor}`);
    const page = graphql(args);
    const search =
      isObject(page) && isObject(page.data) ? page.data.search : undefined;
    for (const error of pageErrors(
      page,
      isObject(search) && isList(search.nodes) ? search.nodes : [],
    )) {
      if (error.held) continue;
      (error.checksOnly ? unreadable : errors).push(error.line);
    }
    if (
      !isObject(search) ||
      !isList(search.nodes) ||
      !isObject(search.pageInfo)
    )
      throw new Error(
        `The pull request search answered no search result: ${errors.join("; ") || "and no error"}`,
      );
    pulls.push(...search.nodes.flatMap((node) => parsePull(node) ?? []));
    cursor =
      search.pageInfo.hasNextPage === true && isText(search.pageInfo.endCursor)
        ? search.pageInfo.endCursor
        : null;
  } while (cursor !== null);
  return { pulls, unreadable, errors };
}

function isBehind(pull: RenovatePull): boolean {
  const answer = gh([
    "api",
    `repos/${pull.repo}/compare/${encodeURIComponent(pull.baseRef)}...${pull.headSha}`,
  ]);
  const comparison = parseAnswer(answer);
  if (comparison === undefined)
    throw new Error(`gh api compare answered no JSON: ${firstLine(answer)}`);
  return (
    isObject(comparison) &&
    isNumber(comparison.behind_by) &&
    comparison.behind_by > 0
  );
}

/** How the summary names what turned auto-merge off on a pull request the sweep re-arms. */
const DISARMS: Readonly<Record<Disarm, string>> = {
  queue: "removed from the merge queue",
  close: "auto-merge dropped when it was closed",
  never: "auto-merge never armed",
  other: "auto-merge turned off",
};

function rearm(pull: RenovatePull): void {
  gh([
    "pr",
    "merge",
    "-R",
    pull.repo,
    String(pull.number),
    "--squash",
    "--auto",
  ]);
}

/** Puts `EJECTED_LABEL` on the pull request, creating it in the repository first, or takes it off. */
function label(pull: RenovatePull, on: boolean): void {
  const number = String(pull.number);
  if (!on) {
    gh([
      "pr",
      "edit",
      "-R",
      pull.repo,
      number,
      "--remove-label",
      EJECTED_LABEL,
    ]);
    return;
  }
  gh([
    "label",
    "create",
    EJECTED_LABEL,
    "-R",
    pull.repo,
    "--color",
    "d93f0b",
    "--description",
    EJECTED_LABEL_DESCRIPTION,
    "--force",
  ]);
  gh(["pr", "edit", "-R", pull.repo, number, "--add-label", EJECTED_LABEL]);
}

/** Ticks the rebase checkbox in the body as it is now, since Renovate may have rewritten it since the search. */
function requestRebase(pull: RenovatePull): void {
  const body = gh([
    "pr",
    "view",
    "-R",
    pull.repo,
    String(pull.number),
    "--json",
    "body",
    "--jq",
    ".body",
  ]).replace(/\n$/, "");
  const ticked = tickRebase(body);
  if (ticked !== body)
    gh(
      ["pr", "edit", "-R", pull.repo, String(pull.number), "--body-file", "-"],
      ticked,
    );
}

const [org, flag] = process.argv.slice(2);
if (
  org === undefined ||
  org === "--help" ||
  (flag !== undefined && flag !== "--dry-run")
) {
  process.stdout.write(usage);
  process.exit(org === "--help" ? 0 : 2);
}
const dryRun = flag === "--dry-run";

let search: Search;
try {
  search = searchPulls(org);
} catch (error) {
  process.stdout.write(
    `::error::${error instanceof Error ? error.message.split("\n")[0] : String(error)}\n`,
  );
  process.exit(1);
}
for (const error of [...search.unreadable, ...search.errors])
  process.stdout.write(`::warning::${error}\n`);
let failed = search.errors.length > 0 ? 1 : 0;
for (const pull of search.pulls) {
  const link = `${pull.repo}#${pull.number}`;
  try {
    const move = moveOf(pull, () => isBehind(pull), Date.now());
    if (move === "rearm") {
      if (!dryRun) rearm(pull);
      process.stdout.write(
        `- ${link}: re-arm auto-merge (green, ${DISARMS[pull.disarm]})\n`,
      );
    } else if (move === "rebase") {
      if (!dryRun) requestRebase(pull);
      process.stdout.write(
        `- ${link}: ask Renovate to rebase (${pull.checks === "red" ? "red" : pull.conflicting ? "in conflict" : DISARMS.queue}, behind ${pull.baseRef})\n`,
      );
    }
    const ejected = isEjected(pull);
    if (ejected !== pull.labelled) {
      if (!dryRun) label(pull, ejected);
      const head = pull.headSha.slice(0, 7);
      process.stdout.write(
        ejected
          ? `- ${link}: label ${EJECTED_LABEL} (the merge queue removed ${head})\n`
          : `- ${link}: drop ${EJECTED_LABEL} (new head ${head})\n`,
      );
    }
  } catch (error) {
    failed = 1;
    process.stdout.write(
      `::error::${link}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}\n`,
    );
  }
}
const unreadable = search.unreadable.length;
if (unreadable > 0) {
  const count =
    unreadable === 1 ? "1 pull request" : `${unreadable} pull requests`;
  process.stdout.write(
    `${count} could not be read: the release app needs Checks and Commit statuses read access\n`,
  );
}
process.exit(failed);
