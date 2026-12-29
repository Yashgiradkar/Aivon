import { openai } from "@ai-sdk/openai";

/**
 * Centralized Model Registry & Configuration
 *
 * Override the primary/fallback chat model via env var (e.g. OPENAI_PRIMARY_MODEL=gpt-4.1-mini)
 * without code changes.
 */
export const PRIMARY_CHAT_MODEL =
  process.env.OPENAI_PRIMARY_MODEL || "gpt-4o-mini";
export const FALLBACK_CHAT_MODEL =
  process.env.OPENAI_FALLBACK_MODEL || "gpt-4.1-mini";

export const AI_MODELS: Record<string, ReturnType<typeof openai.chat> | ReturnType<typeof openai.embedding>> = {
  primary: openai.chat(PRIMARY_CHAT_MODEL),
  fallback: openai.chat(FALLBACK_CHAT_MODEL),
  highQuality: openai.chat("gpt-4o"),
  embedding: openai.embedding("text-embedding-3-small"),
  summarizer: openai.chat(PRIMARY_CHAT_MODEL),
};

export type ModelRole = "primary" | "fallback" | "highQuality" | "embedding" | "summarizer";


export const TOKEN_BUDGETS = {
  customerResponse: 600,
  searchInterpreter: 400,
  escalationSummary: 300,
  operatorEnhancement: 400,
  classification: 150,
} as const;
