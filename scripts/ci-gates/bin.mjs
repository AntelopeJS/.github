#!/usr/bin/env node
import { run } from "./gates.mjs";

const { code, output } = await run(
  process.argv.slice(2),
  process.cwd(),
  process.env,
);
process.stdout.write(output);
process.exitCode = code;
