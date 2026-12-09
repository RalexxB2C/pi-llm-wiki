/**
 * Per-prompt recall for Claude Code's UserPromptSubmit hook.
 *
 * Mirrors pi's `before_agent_start` auto-recall in extensions/llm-wiki/index.ts:
 * same applicability gate (project vault, or the personal vault when
 * `ambientPersonalVault` allows it), same `autoRecall` opt-out, same search
 * (top 3, AUTO_RECALL_MIN_SCORE, primary vault only) and the same formatting, including
 * the links-only mode for large vaults. Returns "" when nothing should be
 * injected.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  AUTO_RECALL_MIN_SCORE,
  formatRecallContext,
  searchWikiHybrid,
  shouldUseLinksFirst,
  vaultPageCount,
} from "../extensions/llm-wiki/lib/recall.js";
import {
  autoRecallEnabled,
  loadTaskConfig,
  personalVaultIsAmbient,
} from "../extensions/llm-wiki/lib/task-config.js";
import { resolveProjectVaultRoot, resolveVaultPaths } from "../extensions/llm-wiki/lib/utils.js";

export async function buildPromptRecall(cwd: string, prompt: string): Promise<string> {
  if (!prompt.trim()) return "";

  const config = loadTaskConfig(cwd);
  if (!autoRecallEnabled(config)) return "";
  if (resolveProjectVaultRoot(cwd) === null && !personalVaultIsAmbient(config)) return "";

  const paths = resolveVaultPaths(cwd);
  if (!existsSync(join(paths.dotWiki, "config.json"))) return "";

  const results = await searchWikiHybrid(paths, prompt, 3, AUTO_RECALL_MIN_SCORE, false, {
    config,
  });
  if (results.length === 0) return "";

  const linksOnly = shouldUseLinksFirst(vaultPageCount(paths, false), config);
  return formatRecallContext(results, {
    linksOnly,
    skillInlineMax: config.recallSkillInlineMax,
  });
}
