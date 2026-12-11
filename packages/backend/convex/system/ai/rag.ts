import { openai } from "@ai-sdk/openai";
import { RAG } from "@convex-dev/rag";
import { components } from "../../_generated/api";

/**
 * Standard RAG Instance (1536-dimensional text-embedding-3-small)
 * Defaults to cost-effective embedding generation for documents <= 50 pages.
 */
const rag = new RAG(components.rag, {
  textEmbeddingModel: openai.embedding("text-embedding-3-small"),
  embeddingDimension: 1536,
});

/**
 * High-Precision RAG Instance (3072-dimensional text-embedding-3-large)
 * Used automatically for >100-page documents or dense tabular/SLA terminology
 * under dimension-segregated `${orgId}:large` namespaces.
 */
export const ragLarge = new RAG(components.rag, {
  textEmbeddingModel: openai.embedding("text-embedding-3-large"),
  embeddingDimension: 3072,
});

export default rag;

// Export Adaptive Document Tiering logic, criteria, and namespace helpers
export * from "./rag/adaptiveTiering";
