/**
 * RAG Query Normalization & Pre-processing
 * Preserves exact codes, punctuation, and quoted phrases for lexical search
 * while providing standard clean tokens for vector embedding.
 */

export function normalizeSearchQuery(rawQuery: string): string {
  if (!rawQuery) return "";

  // Preserves quoted phrases, exact alphanumeric codes (WC-104), underscores, and hyphens
  return rawQuery
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extracts the core question from very long messages that contain repeated or
 * unrelated filler text so retrieval searches for the actual user intent.
 */
export function extractRetrievalQuestion(rawQuery: string): string {
  if (!rawQuery) return "";
  const trimmed = rawQuery.trim();
  if (trimmed.length <= 450) return trimmed;

  // Deduplicate repeated sentences/lines first
  const segments = trimmed
    .split(/(?:\r?\n)+|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const counts = new Map<string, number>();
  for (const seg of segments) {
    const key = seg.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  // Keep unique / low-frequency segments
  const unique = segments.filter((seg) => (counts.get(seg.toLowerCase()) ?? 0) <= 2);

  // Prefer trailing question sentences if present
  const questions = unique.filter((s) => s.includes("?"));
  if (questions.length > 0) {
    return questions.slice(-2).join(" ").trim();
  }

  // Otherwise take the last 2 unique segments (bounded to 450 chars)
  const tail = unique.slice(-2).join(" ").trim();
  return (tail || trimmed.slice(-450)).slice(0, 450);
}

/**
 * Strips special characters for dense embedding models that perform better with clean prose
 */
export function cleanDenseQuery(rawQuery: string): string {
  if (!rawQuery) return "";

  return rawQuery
    .toLowerCase()
    .replace(/[^\w\s.-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
