/** The `needs` list of the gate job, one entry per line as oxfmt formats a list over 80 columns. */
export const gateNeeds = new RegExp(
  `^ {4}needs:\\n {6}\\[\\n${[
    "eligibility",
    "shards",
    "node",
    "stress",
    "formal",
    "e2e-suite",
    "e2e",
    "e2e-report",
    "rehearsal-plan",
    "rehearsal",
  ]
    .map((job) => ` {8}${job},\\n`)
    .join("")} {6}\\]$`,
  "m",
);
