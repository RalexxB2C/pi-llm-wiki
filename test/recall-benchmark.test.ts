import { readFileSync, writeFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { AUTO_RECALL_MIN_SCORE, searchWikiHybrid } from "../extensions/llm-wiki/lib/recall.js";
import { loadTaskConfig } from "../extensions/llm-wiki/lib/task-config.js";
import { resolveVaultPaths } from "../extensions/llm-wiki/lib/utils.js";
import {
  type BenchObservation,
  type BenchQuery,
  parseQuerySet,
  renderMarkdown,
  summarize,
} from "./helpers/recall-benchmark.js";

describe("parseQuerySet", () => {
  const valid = {
    version: 1,
    queries: [
      { id: "topic-ru", lang: "ru", query: "почему падает деплой", expected: ["sources/a"] },
      { id: "topic-en", lang: "en", query: "why deployment fails", expected: ["sources/a"] },
    ],
  };

  it("keeps id, language, text and expected pages", () => {
    expect(parseQuerySet(valid)).toEqual(valid.queries);
  });

  it("rejects a file without a non-empty query list", () => {
    expect(() => parseQuerySet({})).toThrow(/non-empty array/);
    expect(() => parseQuerySet({ queries: [] })).toThrow(/non-empty array/);
    expect(() => parseQuerySet(null)).toThrow(/non-empty array/);
  });

  it("rejects an unsupported language", () => {
    expect(() =>
      parseQuerySet({ queries: [{ id: "a", lang: "de", query: "x", expected: ["p"] }] }),
    ).toThrow(/"ru" or "en"/);
  });

  it("rejects an empty query text or empty expected list", () => {
    expect(() =>
      parseQuerySet({ queries: [{ id: "a", lang: "ru", query: "  ", expected: ["p"] }] }),
    ).toThrow(/queries\[0\]/);
    expect(() =>
      parseQuerySet({ queries: [{ id: "a", lang: "ru", query: "x", expected: [] }] }),
    ).toThrow(/expected/);
  });

  it("rejects duplicate query ids", () => {
    expect(() =>
      parseQuerySet({
        queries: [
          { id: "a", lang: "ru", query: "x", expected: ["p"] },
          { id: "a", lang: "en", query: "y", expected: ["p"] },
        ],
      }),
    ).toThrow(/duplicate/i);
  });
});

describe("summarize", () => {
  const queries: BenchQuery[] = [
    { id: "a", lang: "ru", query: "q-a", expected: ["p1"] },
    { id: "b", lang: "ru", query: "q-b", expected: ["p2"] },
  ];
  const observations: BenchObservation[] = [
    { id: "a", lang: "ru", mode: "mcp", rankedIds: ["x", "p1", "y"] },
    { id: "b", lang: "ru", mode: "mcp", rankedIds: ["q1"] },
    { id: "a", lang: "ru", mode: "auto", rankedIds: ["p1"] },
    { id: "b", lang: "ru", mode: "auto", rankedIds: [] },
  ];

  it("counts relevant rows per slot and averages reciprocal rank", () => {
    const stats = summarize(queries, observations);
    const mcpRu = stats.find((s) => s.mode === "mcp" && s.lang === "ru");
    expect(mcpRu).toEqual({ mode: "mcp", lang: "ru", hits: 1, slots: 4, queries: 2, mrr: 0.25 });

    const autoRu = stats.find((s) => s.mode === "auto" && s.lang === "ru");
    expect(autoRu).toEqual({ mode: "auto", lang: "ru", hits: 1, slots: 1, queries: 2, mrr: 0.5 });
  });

  it("reports an empty slice for a language with no observations", () => {
    const en = summarize(queries, observations).find((s) => s.mode === "mcp" && s.lang === "en");
    expect(en).toEqual({ mode: "mcp", lang: "en", hits: 0, slots: 0, queries: 0, mrr: 0 });
  });

  it("renders a markdown table with hits, precision and MRR", () => {
    const table = renderMarkdown(summarize(queries, observations));
    expect(table).toContain("| mcp | ru | 1/4 | 0.25 | 0.250 |");
    expect(table).toContain("| auto | ru | 1/1 | 1.00 | 0.500 |");
  });
});

// Real-vault baseline (issue #5). Off unless the CLI passes a project vault and a
// private query file: `node scripts/recall-benchmark.mjs --project <dir> --queries <file>`.
// Query files and vault output carry private page IDs, so they never enter the repo.
const projectDir = process.env.WIKI_BENCH_PROJECT;
const queriesFile = process.env.WIKI_BENCH_QUERIES;
const outFile = process.env.WIKI_BENCH_OUT;

describe.skipIf(!projectDir || !queriesFile)("real-vault recall benchmark", () => {
  // test/setup-env.ts repoints PI_CODING_AGENT_DIR at a temp dir for hermetic unit
  // tests; the benchmark must read the real agent settings to find the embedder.
  beforeAll(() => {
    const realAgentDir = process.env.WIKI_BENCH_AGENT_DIR;
    if (realAgentDir) process.env.PI_CODING_AGENT_DIR = realAgentDir;
    else delete process.env.PI_CODING_AGENT_DIR;
  });

  it("prints hits and MRR per language and mode", async () => {
    if (!projectDir || !queriesFile)
      throw new Error("missing WIKI_BENCH_PROJECT or WIKI_BENCH_QUERIES");

    const queries = parseQuerySet(JSON.parse(readFileSync(queriesFile, "utf8")));
    const paths = resolveVaultPaths(projectDir);
    const config = loadTaskConfig(projectDir);

    const observations: BenchObservation[] = [];
    for (const query of queries) {
      // Same calls as the two shipped surfaces: MCP wiki_recall and auto-recall.
      for (const mode of ["mcp", "auto"] as const) {
        const results =
          mode === "mcp"
            ? await searchWikiHybrid(paths, query.query, 5, 0, true, { config })
            : await searchWikiHybrid(paths, query.query, 3, AUTO_RECALL_MIN_SCORE, false, {
                config,
              });
        observations.push({
          id: query.id,
          lang: query.lang,
          mode,
          rankedIds: results.map((result) => result.id),
        });
      }
    }

    const stats = summarize(queries, observations);
    if (outFile) writeFileSync(outFile, `${JSON.stringify({ stats, observations }, null, 2)}\n`);
    console.log(`\n${renderMarkdown(stats)}\n`);
    expect(stats.length).toBe(4);
  }, 600_000);
});
