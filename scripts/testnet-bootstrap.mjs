#!/usr/bin/env node
import { operatorCli } from "../dist/testnet-bootstrap.js";
try {
  await operatorCli();
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Operator command failed",
  );
  process.exitCode = 1;
}
