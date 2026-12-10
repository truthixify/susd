#!/usr/bin/env node
import { startCli } from "../dist/cli.js";
try {
  await startCli();
} catch (e) {
  console.error(e instanceof Error ? e.message : "SUSD startup failed");
  process.exitCode = 1;
}
