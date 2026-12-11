export interface ModeInputs {
  version: string;
  commit: string;
  pullRequest: string;
  preview: string;
}

export function lockfile(
  spec: string,
  version: string,
  name = "@antelopejs/interface-database",
): string {
  return [
    "lockfileVersion: '9.0'",
    "",
    "importers:",
    "",
    "  .:",
    "    dependencies:",
    `      '${name}':`,
    `        specifier: ${spec}`,
    `        version: ${version}`,
    "",
    "packages:",
    "",
    `  '${name}@${version}':`,
    "    resolution: {integrity: sha512-x}",
    "",
  ].join("\n");
}
