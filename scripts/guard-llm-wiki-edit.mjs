#!/usr/bin/env node
// Claude Code PreToolUse guard: deny Edit|Write|NotebookEdit calls that target
// .llm-wiki/raw/** or .llm-wiki/meta/** (immutable sources / generated state).
// Reads the hook input JSON on stdin; allow = exit 0 with no output,
// deny = exit 0 with a hookSpecificOutput permissionDecision of "deny".
import { readFileSync } from "node:fs";

let input;
try {
  input = JSON.parse(readFileSync(0, "utf8") || "{}");
} catch {
  process.exit(0);
}
const toolInput = input?.tool_input ?? {};
const filePath = String(toolInput.file_path ?? toolInput.notebook_path ?? "");
if (/(^|[/\\])\.llm-wiki[/\\](raw|meta)([/\\]|$)/.test(filePath)) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `Blocked direct edit of ${filePath}. This is immutable or generated wiki state — use the wiki tools (wiki_ensure_page, wiki_capture_source, wiki_retro, wiki_observe, wiki_log_event, wiki_ingest) so metadata stays consistent.`,
      },
    }),
  );
}
process.exit(0);
