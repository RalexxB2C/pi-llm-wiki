#!/usr/bin/env node
// Claude Code UserPromptSubmit hook: inject relevant wiki pages for the prompt
// as additional context, like pi's before_agent_start recall. Silent (exit 0,
// no output) whenever recall does not apply, the runtime is not compiled yet,
// or anything fails — a recall problem must never block the user's prompt.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runtimeStatus } from "./claude-bootstrap.mjs";

try {
  const event = JSON.parse(readFileSync(0, "utf8") || "{}");
  const prompt = typeof event?.prompt === "string" ? event.prompt : "";
  const cwd = typeof event?.cwd === "string" && event.cwd.trim() ? event.cwd : process.cwd();
  const status = runtimeStatus();
  if (prompt.trim() && status.compiled) {
    const { buildPromptRecall } = await import(
      pathToFileURL(join(status.distDir, "mcp", "claude-recall.js")).href
    );
    const additionalContext = await buildPromptRecall(cwd, prompt);
    if (additionalContext) {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext },
        }),
      );
    }
  }
} catch (err) {
  process.stderr.write(`[llm-wiki] recall skipped: ${err?.message ?? err}\n`);
}
process.exit(0);
