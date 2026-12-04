/**
 * Pure helpers for the real-vault recall benchmark (issue #5).
 *
 * The benchmark itself is manual (`scripts/recall-benchmark.mjs`): it runs the
 * shipped recall against a developer's real vaults, so nothing here touches the
 * filesystem. Query files hold private page IDs and live outside the repo.
 */
import type { BenchmarkQuery } from "../fixtures/retrieval-benchmark/fixture.js";
import { type BenchmarkRun, evaluateBenchmark } from "./retrieval-metrics.js";

export type BenchLang = "ru" | "en";
export type BenchMode = "mcp" | "auto";

export interface BenchQuery {
  id: string;
  lang: BenchLang;
  query: string;
  /** Page IDs that count as relevant for this query (private, never committed). */
  expected: string[];
}

export interface BenchObservation {
  /** Query ID the ranking answers. */
  id: string;
  lang: BenchLang;
  mode: BenchMode;
  /** Page IDs the surface returned, best first. */
  rankedIds: string[];
}

export interface BenchStats {
  mode: BenchMode;
  lang: BenchLang;
  /** Relevant rows returned. */
  hits: number;
  /** Rows returned (k differs per surface and per query). */
  slots: number;
  queries: number;
  mrr: number;
}

const LANGS: BenchLang[] = ["ru", "en"];
const MODES: BenchMode[] = ["mcp", "auto"];

function fail(where: string, message: string): never {
  throw new Error(`queries.json ${where}: ${message}`);
}

/** Validate a parsed `queries.json` and return its query list. */
export function parseQuerySet(raw: unknown): BenchQuery[] {
  const list = (raw as { queries?: unknown } | null)?.queries;
  if (!Array.isArray(list) || list.length === 0) {
    fail("queries", "must be a non-empty array");
  }

  const seen = new Set<string>();
  return list.map((entry, index) => {
    const where = `queries[${index}]`;
    const q = entry as Record<string, unknown>;
    if (typeof q.id !== "string" || q.id.trim() === "")
      fail(where, "`id` must be a non-empty string");
    if (q.lang !== "ru" && q.lang !== "en") fail(where, '`lang` must be "ru" or "en"');
    if (typeof q.query !== "string" || q.query.trim() === "") {
      fail(where, "`query` must be a non-empty string");
    }
    if (
      !Array.isArray(q.expected) ||
      q.expected.length === 0 ||
      !q.expected.every((id) => typeof id === "string" && id !== "")
    ) {
      fail(where, "`expected` must be a non-empty array of page IDs");
    }
    if (seen.has(q.id)) fail(where, `duplicate id "${q.id}"`);
    seen.add(q.id);
    return { id: q.id, lang: q.lang, query: q.query, expected: q.expected as string[] };
  });
}

function toBenchmarkQuery(query: BenchQuery): BenchmarkQuery {
  return {
    id: query.id,
    text: query.query,
    category: "exact_lookup",
    split: "train",
    judgments: query.expected.map((pageId) => ({ pageId, grade: 1, role: "canonical" })),
    autoExpectation: "hit",
  };
}

/** Hits/slots and MRR per mode x language, in a stable MCP-then-auto order. */
export function summarize(queries: BenchQuery[], observations: BenchObservation[]): BenchStats[] {
  const queryById = new Map(queries.map((query) => [query.id, query]));

  return MODES.flatMap((mode) =>
    LANGS.map((lang) => {
      const rows = observations.filter((o) => o.mode === mode && o.lang === lang);
      const judged = rows.map((row) => ({ row, query: queryById.get(row.id) }));
      const scored = judged.flatMap(({ row, query }) =>
        query ? [{ row, query, expected: new Set(query.expected) }] : [],
      );

      let hits = 0;
      let slots = 0;
      for (const { row, expected } of scored) {
        hits += row.rankedIds.filter((id) => expected.has(id)).length;
        slots += row.rankedIds.length;
      }

      const runs: BenchmarkRun[] = scored.map(({ row }) => ({
        queryId: row.id,
        rankedPageIds: row.rankedIds,
        autoPageIds: row.rankedIds,
      }));
      const mrr =
        scored.length === 0
          ? 0
          : evaluateBenchmark(
              scored.map(({ query }) => toBenchmarkQuery(query)),
              runs,
            ).all.mrr;

      return { mode, lang, hits, slots, queries: scored.length, mrr };
    }),
  );
}

/** Markdown table of the baseline numbers, ready to paste into the issue. */
export function renderMarkdown(stats: BenchStats[]): string {
  const lines = [
    "| mode | lang | hits/slots | precision | MRR | queries |",
    "| --- | --- | --- | --- | --- | --- |",
    ...stats.map((s) => {
      const precision = s.slots === 0 ? 0 : s.hits / s.slots;
      return `| ${s.mode} | ${s.lang} | ${s.hits}/${s.slots} | ${precision.toFixed(2)} | ${s.mrr.toFixed(3)} | ${s.queries} |`;
    }),
  ];
  return lines.join("\n");
}
