import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CopilotChatRequest } from "./protocol";

export interface KnowledgeBaseSection {
  heading?: string;
  parents?: string[];
  navigation_clues?: string[];
  action_labels?: string[];
}

export interface KnowledgeBaseArticle {
  url: string;
  title: string;
  module?: string;
  breadcrumbs?: string[];
  summary?: string;
  ui_paths?: string[];
  navigation_clues?: string[];
  action_labels?: string[];
  sections?: KnowledgeBaseSection[];
  related_articles?: Array<{ title?: string; url?: string }>;
  search_terms?: string[];
}

export interface KnowledgeBaseMatch {
  article: KnowledgeBaseArticle;
  score: number;
  matchedTerms: string[];
  relevantSections: KnowledgeBaseSection[];
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "at",
  "do",
  "find",
  "for",
  "how",
  "i",
  "in",
  "is",
  "me",
  "my",
  "of",
  "on",
  "or",
  "the",
  "to",
  "we",
  "what",
  "where",
  "with",
]);

type QuerySignal = {
  term: string;
  weight: number;
};

let cachedArticles: KnowledgeBaseArticle[] | null = null;

function cleanText(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values) {
    const cleaned = cleanText(value);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
  }

  return result;
}

function extractSignals(text: string | undefined, weight: number): QuerySignal[] {
  const cleaned = cleanText(text);
  if (!cleaned) return [];

  const tokens = cleaned
    .split(" ")
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));

  const phrases: string[] = [];
  for (let index = 0; index < tokens.length - 1; index += 1) {
    phrases.push(`${tokens[index]} ${tokens[index + 1]}`);
  }

  const terms = uniqueStrings([...tokens, ...phrases]);
  return terms.map((term) => ({ term, weight }));
}

function requestSignals(request: CopilotChatRequest): QuerySignal[] {
  const domTerms = (request.context?.domSnippets ?? [])
    .slice(0, 5)
    .flatMap((snippet) => extractSignals(snippet.text, 0.3));

  const routeTerms = String(request.context?.route ?? "")
    .split(/[/?#_.:-]+/)
    .flatMap((part) => extractSignals(part, 0.4));

  return [
    ...extractSignals(request.transcript, 1),
    ...extractSignals(request.context?.selectedText, 0.7),
    ...extractSignals(request.context?.workflow, 0.5),
    ...routeTerms,
    ...domTerms,
  ];
}

function scoreField(text: string, signal: QuerySignal, baseWeight: number): number {
  const field = cleanText(text);
  if (!field) return 0;
  if (field === signal.term) return baseWeight * signal.weight * 2.5;
  if (field.startsWith(`${signal.term} `) || field.endsWith(` ${signal.term}`)) {
    return baseWeight * signal.weight * 1.8;
  }
  if (field.includes(signal.term)) return baseWeight * signal.weight;
  return 0;
}

function scoreSection(section: KnowledgeBaseSection, signals: QuerySignal[]): number {
  let score = 0;
  for (const signal of signals) {
    score += scoreField(section.heading ?? "", signal, 10);
    for (const clue of section.navigation_clues ?? []) {
      score += scoreField(clue, signal, 6);
    }
    for (const label of section.action_labels ?? []) {
      score += scoreField(label, signal, 6);
    }
  }
  return score;
}

export function rankKnowledgeBaseArticles(
  articles: KnowledgeBaseArticle[],
  request: CopilotChatRequest,
  limit = 4
): KnowledgeBaseMatch[] {
  const signals = requestSignals(request);
  if (signals.length === 0) return [];

  const matches: KnowledgeBaseMatch[] = [];

  for (const article of articles) {
    let score = 0;
    const matchedTerms = new Set<string>();
    const fields: Array<[string | undefined, number]> = [
      [article.title, 12],
      [article.module, 8],
      [article.summary, 4],
      [(article.breadcrumbs ?? []).join(" > "), 6],
      [(article.ui_paths ?? []).join(" | "), 8],
      [(article.navigation_clues ?? []).join(" | "), 5],
      [(article.action_labels ?? []).join(" | "), 6],
      [(article.search_terms ?? []).join(" | "), 9],
      [article.related_articles?.map((item) => item.title ?? "").join(" | "), 3],
    ];

    for (const signal of signals) {
      let signalMatched = false;

      for (const [text, baseWeight] of fields) {
        const points = scoreField(text ?? "", signal, baseWeight);
        if (points > 0) {
          score += points;
          signalMatched = true;
        }
      }

      if (signalMatched) {
        matchedTerms.add(signal.term);
      }
    }

    const relevantSections = (article.sections ?? [])
      .map((section) => ({ section, score: scoreSection(section, signals) }))
      .filter((entry) => entry.score > 0)
      .sort((left, right) => right.score - left.score)
      .slice(0, 3)
      .map((entry) => entry.section);

    if (relevantSections.length > 0) {
      score += relevantSections.length * 4;
    }

    if (score <= 0) continue;

    matches.push({
      article,
      score,
      matchedTerms: Array.from(matchedTerms).slice(0, 8),
      relevantSections,
    });
  }

  return matches
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      return left.article.title.localeCompare(right.article.title);
    })
    .slice(0, limit);
}

export function getKnowledgeBaseMatches(
  request: CopilotChatRequest,
  limit = 4
): KnowledgeBaseMatch[] {
  return rankKnowledgeBaseArticles(loadKnowledgeBaseArticles(), request, limit);
}

function loadKnowledgeBaseArticles(): KnowledgeBaseArticle[] {
  if (cachedArticles) {
    return cachedArticles;
  }

  try {
    const currentDir = fileURLToPath(new URL(".", import.meta.url));
    const repoRoot = path.resolve(currentDir, "../../../");
    const kbPath = path.join(repoRoot, "docs", "airbase-kb-enriched.json");
    const parsed = JSON.parse(readFileSync(kbPath, "utf8")) as {
      articles?: KnowledgeBaseArticle[];
    };
    cachedArticles = parsed.articles ?? [];
  } catch {
    cachedArticles = [];
  }

  return cachedArticles;
}
