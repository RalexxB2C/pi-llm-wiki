import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rebuildMetadata } from "../extensions/llm-wiki/lib/metadata.js";
import { ensureVaultStructure, getVaultPaths } from "../extensions/llm-wiki/lib/utils.js";
import { buildPromptRecall } from "../mcp/claude-recall.js";
import { dataDir, runtimeManifest } from "../scripts/claude-bootstrap.mjs";
import { rootDir } from "./helpers.js";

function runGuard(toolInput: Record<string, unknown>): string {
  return execFileSync(process.execPath, [join(rootDir, "scripts", "guard-llm-wiki-edit.mjs")], {
    input: JSON.stringify({ tool_name: "Edit", tool_input: toolInput }),
    encoding: "utf8",
  });
}

describe("Claude Code PreToolUse guard", () => {
  it.each([
    ["file_path", "/p/.llm-wiki/meta/registry.json"],
    ["file_path", "/p/.llm-wiki/raw/sources/SRC-2026-01-01-001/source.md"],
    ["notebook_path", "/p/.llm-wiki/raw/notes/analysis.ipynb"],
  ])("denies %s %s with a hookSpecificOutput decision", (key, path) => {
    const output = JSON.parse(runGuard({ [key]: path }));
    expect(output.hookSpecificOutput).toMatchObject({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
    });
    expect(output.hookSpecificOutput.permissionDecisionReason).toContain(path);
    expect(output).not.toHaveProperty("permissionDecision");
  });

  it("allows wiki pages and unrelated files", () => {
    expect(runGuard({ file_path: "/p/.llm-wiki/wiki/concepts/a.md" })).toBe("");
    expect(runGuard({ file_path: "/p/src/meta/raw.ts" })).toBe("");
  });
});

describe("Claude Code runtime bootstrap", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("installs the runtime-only peers and build tools next to the dependencies", () => {
    const manifest = runtimeManifest(rootDir);
    for (const name of [
      "@modelcontextprotocol/server",
      "@earendil-works/pi-coding-agent",
      "@earendil-works/pi-ai",
      "typebox",
      "typescript",
      "@types/node",
    ]) {
      expect(manifest.dependencies, name).toHaveProperty([name]);
    }
    expect(manifest.optionalDependencies).toHaveProperty(["@tobilu/qmd"]);
  });

  it("ignores an unexpanded CLAUDE_PLUGIN_DATA placeholder", () => {
    delete process.env.CLAUDE_PLUGIN_DATA;
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal Claude Code placeholder
    process.env.LLM_WIKI_PLUGIN_DATA = "${CLAUDE_PLUGIN_DATA}";
    expect(dataDir()).not.toContain("${");
    process.env.CLAUDE_PLUGIN_DATA = "/data/llm-wiki";
    expect(dataDir()).toBe("/data/llm-wiki");
  });
});

describe("Claude Code per-prompt recall", () => {
  let tmpDir: string;
  let vault: string;
  const prevWikiHome = process.env.WIKI_HOME;

  beforeEach(() => {
    tmpDir = join(rootDir, "tmp", `claude-recall-${Date.now()}-${Math.random().toString(36)}`);
    process.env.WIKI_HOME = join(tmpDir, "home");
    mkdirSync(process.env.WIKI_HOME, { recursive: true });
    vault = join(tmpDir, "project");
    const paths = getVaultPaths(vault);
    ensureVaultStructure(paths);
    writeFileSync(join(paths.dotWiki, "config.json"), JSON.stringify({ name: "Recall" }));
    mkdirSync(join(paths.wiki, "concepts"), { recursive: true });
    writeFileSync(
      join(paths.wiki, "concepts", "sitemap-indexability.md"),
      '---\ntype: concept\ntitle: "Sitemap indexability"\ncreated: 2026-05-11\nupdated: 2026-05-11\nsources: []\nsummary: "Which pages the sitemap lists"\n---\n\n# Sitemap indexability\n\nThe sitemap lists only indexable pages.\n',
    );
    expect(rebuildMetadata(paths).ok).toBe(true);
  });

  afterEach(() => {
    if (prevWikiHome === undefined) delete process.env.WIKI_HOME;
    else process.env.WIKI_HOME = prevWikiHome;
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("injects matching pages from the project vault", async () => {
    const context = await buildPromptRecall(vault, "fix the sitemap indexability rules");
    expect(context).toContain("concepts/sitemap-indexability");
  });

  it("stays silent for empty prompts, no matches, and autoRecall: false", async () => {
    expect(await buildPromptRecall(vault, "   ")).toBe("");
    expect(await buildPromptRecall(vault, "zzqx unrelated gibberish")).toBe("");
    mkdirSync(join(vault, ".pi"), { recursive: true });
    writeFileSync(
      join(vault, ".pi", "settings.json"),
      JSON.stringify({ "llm-wiki": { autoRecall: false } }),
    );
    expect(await buildPromptRecall(vault, "fix the sitemap indexability rules")).toBe("");
  });
});

describe("Claude Code MCP launcher while the runtime is missing", () => {
  it("answers the handshake at once instead of hitting the connect timeout", async () => {
    const data = join(rootDir, "tmp", `claude-mcp-${Date.now()}-${Math.random().toString(36)}`);
    // An empty PATH makes the background npm install fail fast and offline.
    const child = spawn(process.execPath, [join(rootDir, "scripts", "claude-mcp.mjs")], {
      env: { ...process.env, PATH: "", CLAUDE_PLUGIN_DATA: data },
      stdio: ["pipe", "pipe", "ignore"],
    });
    const responses = new Map<number, Record<string, unknown>>();
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
        const message = JSON.parse(buffer.slice(0, i));
        buffer = buffer.slice(i + 1);
        responses.set(message.id, message);
      }
    });
    const request = async (id: number, method: string, params: unknown = {}) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      for (let waited = 0; !responses.has(id) && waited < 5000; waited += 20) {
        await new Promise((done) => setTimeout(done, 20));
      }
      return responses.get(id) as { result: Record<string, unknown> };
    };
    try {
      const init = await request(1, "initialize", { protocolVersion: "2025-06-18" });
      expect(init.result).toMatchObject({
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "llm-wiki" },
      });
      expect((await request(2, "tools/list")).result).toEqual({ tools: [] });
      const call = await request(3, "tools/call", { name: "wiki_status", arguments: {} });
      expect(call.result.isError).toBe(true);
    } finally {
      child.kill();
      rmSync(data, { recursive: true, force: true });
    }
  });
});
