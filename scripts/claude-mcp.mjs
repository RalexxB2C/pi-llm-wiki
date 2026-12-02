#!/usr/bin/env node
// Claude Code MCP launcher for the llm-wiki plugin: make sure the compiled
// runtime in the plugin data directory is current (installing it, or waiting
// for the SessionStart installer, on first use), then start the stdio server
// in this process. Nothing may be written to stdout before the server owns it.
import { pathToFileURL } from "node:url";
import { runtimeStatus, startBackgroundInstall, waitForRuntime } from "./claude-bootstrap.mjs";

// Resolve vaults against the project, not wherever Claude Code spawned us.
const projectDir = process.env.CLAUDE_PROJECT_DIR?.trim();
if (projectDir && !projectDir.includes("${")) {
  try {
    process.chdir(projectDir);
  } catch {
    // Keep the inherited working directory.
  }
}

let status = runtimeStatus();
try {
  if (!status.ready) {
    // Install out of process: if Claude Code's connect timeout kills this
    // launcher, the install still completes and /mcp reconnect then works.
    startBackgroundInstall();
    status = await waitForRuntime();
  }
} catch (err) {
  process.stderr.write(
    `[llm-wiki] MCP runtime is not available: ${err?.message ?? err}. ` +
      "See bootstrap.log in the plugin data directory, then reconnect the server with /mcp.\n",
  );
  process.exit(1);
}

await import(pathToFileURL(status.entry).href);
