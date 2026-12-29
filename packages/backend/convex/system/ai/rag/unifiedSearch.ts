import { internal } from "../../../_generated/api";
import rag, { getTieredNamespace, ragLarge } from "../rag";
import {
  normalizeSearchQuery,
  cleanDenseQuery,
  extractRetrievalQuestion,
} from "./queryNormalizer";
import { routeQuery, RetrievalStrategy, QueryClassification } from "./queryRouter";
import { BM25Index, TenantBM25Cache } from "./bm25";
import { normalizeCandidates, FusedCandidate } from "./fusion";
import { rerankSearchResults } from "./reranker";
import { MultiTenantRetrievalCache } from "../cache/retrievalCache";
import { logAIOperation } from "../observability/logger";
import { ModerationPipeline } from "../security";
import {
  ConflictAnalysisResult,
  detectAndResolveConflicts,
  DocumentGovernanceMetadata,
  extractGovernanceMetadata,
} from "./conflictResolver";

export interface EvidenceItem {
  evidenceId: string;
  sourceDoc: string;
  documentId?: string;
  pageNumber?: number;
  chunkId?: string;
  contentType: "table" | "chart" | "structured_data" | "prose";
  section?: string;
  score: number;
  text: string;
  retrievalSource?: "dense" | "bm25" | "hybrid_rrf";
  governanceMetadata?: DocumentGovernanceMetadata;
}

export interface UnifiedSearchResult {
  evidenceItems: EvidenceItem[];
  formattedEvidenceText: string;
  finalResultText: string;
  effectiveStrategy: RetrievalStrategy;
  fromCache: boolean;
  denseCount: number;
  bm25Count: number;
  fusedCount: number;
  fallbackUsed: boolean;
  fallbackReason?: string;
  conflictAnalysis?: ConflictAnalysisResult;
}

export function detectQueryIntent(query: string): "table_lookup" | "chart_metrics" | "prose" {
  const lower = query.toLowerCase();
  if (
    lower.includes("price") ||
    lower.includes("pricing") ||
    lower.includes("cost") ||
    lower.includes("table") ||
    lower.includes("plan") ||
    lower.includes("tier") ||
    lower.includes("compare") ||
    lower.includes("limit") ||
    lower.includes("refund period")
  ) {
    return "table_lookup";
  }
  if (
    lower.includes("chart") ||
    lower.includes("graph") ||
    lower.includes("trend") ||
    lower.includes("revenue") ||
    lower.includes("monthly") ||
    lower.includes("axis") ||
    lower.includes("growth")
  ) {
    return "chart_metrics";
  }
  return "prose";
}

/**
 * Detects if a spoken voice query mentions a partial or ambiguous policy identifier
 * that needs verbal confirmation before answering.
 */
export function detectAmbiguousVoiceIdentifier(query: string): { isAmbiguous: boolean; suggestedClarification?: string } {
  // Matches fragmented identifiers, e.g. "TEST POL 48273" (missing a digit) or "policy 48273" without prefix
  const incompletePattern = /\b(test[-_\s]?pol[-_\s]?\d{1,5})\b/i;
  const match = query.match(incompletePattern);
  if (match) {
    return {
      isAmbiguous: true,
      suggestedClarification: `I heard policy number ${match[1]}, which seems incomplete. Standard policy numbers have 6 digits, like TEST-POL-482731. Could you please confirm your complete policy number?`,
    };
  }

  // Matches spoken digits with spaces or words, e.g. "policy four eight two seven"
  const spokenWordsPattern = /\bpolicy\s+(?:number\s+)?(zero|one|two|three|four|five|six|seven|eight|nine|\d)+/i;
  const wordMatch = query.match(spokenWordsPattern);
  if (wordMatch && !query.match(/TEST-POL-\d{6}/i)) {
    return {
      isAmbiguous: true,
      suggestedClarification: "Could you please confirm the full policy identifier including the prefix, such as TEST-POL followed by your six-digit number?",
    };
  }

  return { isAmbiguous: false };
}

/**
 * Loads or builds the tenant-isolated BM25 index from Convex database chunks
 */
export async function getOrBuildTenantBM25Index(
  ctx: { runQuery: any },
  orgId: string
): Promise<BM25Index> {
  const cached = TenantBM25Cache.get(orgId);
  if (cached) return cached;

  const index = new BM25Index({ k1: 1.2, b: 0.75 });
  try {
    const chunks = await ctx.runQuery(internal.system.ai.rag.corpus.getTenantCorpus, {
      organizationId: orgId,
    });
    for (const chunk of chunks) {
      index.addDocument({
        id: chunk.id,
        entryId: chunk.entryId,
        title: chunk.title,
        text: chunk.text,
      });
    }
    TenantBM25Cache.set(orgId, index);
  } catch (err) {
    console.error("[BM25] Failed to build tenant index:", err);
  }
  return index;
}

/**
 * Unified multi-format hybrid retrieval engine for both Chat and Voice assistants.
 */
export async function executeUnifiedRetrieval(
  ctx: any,
  options: {
    organizationId: string;
    query: string;
    limit?: number;
    conversationId?: any;
    threadId?: string;
    source?: "chat" | "voice";
  }
): Promise<UnifiedSearchResult> {
  const { organizationId: orgId, limit = 6, conversationId, threadId, source = "chat" } = options;
  const query = extractRetrievalQuestion(options.query);
  const normalizedQuery = normalizeSearchQuery(query);
  const intent = detectQueryIntent(query);
  const candidatePoolLimit = 20;

  // 1. Query-Aware Classification & Retrieval Routing Policy
  const routing: QueryClassification = routeQuery(query);
  let effectiveStrategy: RetrievalStrategy = routing.strategy;
  let fallbackUsed = false;
  let fallbackReason: string | undefined;

  // 2. Check multi-tenant retrieval cache
  const cached = MultiTenantRetrievalCache.get(orgId, normalizedQuery);
  if (cached) {
    logAIOperation({
      event: "rag.search",
      organizationId: orgId,
      conversationId,
      threadId,
      details: {
        source,
        cacheHit: true,
        query: normalizedQuery,
        intent,
        strategy: routing.strategy,
        reasons: routing.reasons,
      },
    });
    return {
      evidenceItems: [],
      formattedEvidenceText: cached.resultText,
      finalResultText: cached.resultText,
      effectiveStrategy: routing.strategy,
      fromCache: true,
      denseCount: 0,
      bm25Count: 0,
      fusedCount: 0,
      fallbackUsed: false,
    };
  }

  const startTime = Date.now();

  // 3. Retrieval Execution Branch Helpers
  // Generic lightweight query expansion for informal/scenario questions with no hard code.
  // Improves recall when user wording differs from formal document terminology.
  let expandedQuery = query;
  if (
    !routing.features.hasExactCode &&
    !routing.features.hasSectionRef &&
    query.split(/\s+/).length >= 3 &&
    query.length <= 240
  ) {
    try {
      const { generateText } = await import("ai");
      const { openai } = await import("@ai-sdk/openai");
      const { text: terms } = await generateText({
        model: openai("gpt-4o-mini"),
        maxTokens: 48,
        temperature: 0,
        system:
          "Given a user support or compliance question, output 5-8 concise formal/technical search keywords or synonyms that would appear in policies, standards, or manuals. Output ONLY space-separated keywords, no sentences.",
        prompt: query,
      });
      const cleaned = terms?.replace(/[\r\n,]+/g, " ").trim();
      if (cleaned) {
        expandedQuery = `${query} ${cleaned}`;
      }
    } catch {
      // Non-fatal: continue with raw query
    }
  }

  const executeDense = async () => {
    try {
      const denseQuery = cleanDenseQuery(expandedQuery) || expandedQuery;
      const largeNamespace = getTieredNamespace(orgId, "large");
      const [stdNs, largeNs] = await Promise.all([
        rag.getNamespace(ctx, { namespace: orgId }),
        ragLarge.getNamespace(ctx, { namespace: largeNamespace }),
      ]);

      const searchLimit = Math.max(candidatePoolLimit, limit * 3);
      const searches: Promise<{
        entries?: Array<{
          title?: string;
          text?: string;
          score?: number;
          entryId?: string;
        }>;
        results?: Array<{
          entryId?: string;
          order?: number;
          score?: number;
          content?: Array<{ text?: string }>;
        }>;
      }>[] = [];

      if (stdNs) {
        searches.push(
          rag.search(ctx, {
            namespace: orgId,
            query: denseQuery,
            limit: searchLimit,
          }) as any,
        );
      }
      if (largeNs) {
        searches.push(
          ragLarge.search(ctx, {
            namespace: largeNamespace,
            query: denseQuery,
            limit: searchLimit,
          }) as any,
        );
      }

      if (searches.length === 0) {
        return [];
      }

      const settled = await Promise.all(searches);
      const hits: Array<{ title?: string; text?: string; score?: number; entryId?: string; id?: string }> = [];

      for (const res of settled) {
        const entryTitleById = new Map<string, string>();
        for (const e of res.entries || []) {
          if (e.entryId) {
            entryTitleById.set(String(e.entryId), e.title || "Knowledge Document");
          }
        }

        // Prefer chunk-level results from @convex-dev/rag so multi-page PDFs aren't collapsed to 1 entry
        if (Array.isArray(res.results) && res.results.length > 0) {
          for (const r of res.results) {
            const text = (r.content || [])
              .map((c) => c?.text || "")
              .filter(Boolean)
              .join("\n\n")
              .trim();
            if (!text) continue;
            const entryId = r.entryId ? String(r.entryId) : undefined;
            hits.push({
              title: (entryId && entryTitleById.get(entryId)) || "Knowledge Document",
              text,
              score: r.score ?? 0.5,
              entryId,
              id: entryId && typeof r.order === "number" ? `${entryId}_chunk_${r.order}` : undefined,
            });
          }
        } else {
          for (const e of res.entries || []) {
            hits.push({
              title: e.title,
              text: e.text,
              score: e.score,
              entryId: e.entryId ? String(e.entryId) : undefined,
            });
          }
        }
      }

      return hits.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    } catch (err) {
      console.error("[DenseSearch] Vector search failed:", err);
      return [];
    }
  };

  const executeBM25 = async () => {
    try {
      const index = await getOrBuildTenantBM25Index(ctx, orgId);
      // Include raw section refs verbatim; use expanded query for informal scenarios
      const bm25Query = routing.features.hasSectionRef
        ? query
        : expandedQuery;
      return index.search(bm25Query, Math.max(candidatePoolLimit, limit * 3));
    } catch (err) {
      console.error("[BM25Search] Lexical search failed:", err);
      return [];
    }
  };

  let denseEntries: Array<{ title?: string; text?: string; score?: number; entryId?: string }> = [];
  let bm25Results: Array<{ id: string; entryId: string; title: string; text: string; score: number }> = [];

  // 4. Execute Selected Strategy with Degraded-Mode Recovery
  if (routing.strategy === "dense") {
    denseEntries = await executeDense();
    if (denseEntries.length === 0) {
      bm25Results = await executeBM25();
      if (bm25Results.length > 0) {
        fallbackUsed = true;
        fallbackReason = "Dense vector search returned 0 results; degraded to BM25";
        effectiveStrategy = "bm25";
      }
    }
  } else if (routing.strategy === "bm25") {
    bm25Results = await executeBM25();
    if (bm25Results.length === 0) {
      denseEntries = await executeDense();
      if (denseEntries.length > 0) {
        fallbackUsed = true;
        fallbackReason = "BM25 search returned 0 results; degraded to Dense vector";
        effectiveStrategy = "dense";
      }
    }
  } else {
    // Hybrid strategy: execute dense and BM25 concurrently
    const [denseOutcome, bm25Outcome] = await Promise.allSettled([
      executeDense(),
      executeBM25(),
    ]);

    denseEntries = denseOutcome.status === "fulfilled" ? denseOutcome.value : [];
    bm25Results = bm25Outcome.status === "fulfilled" ? bm25Outcome.value : [];

    // When query targets an exact identifier code (e.g. TEST-POL-999999) and lexical
    // BM25 returns 0 matches, the policy is absent from this tenant's corpus.
    // Suppress dense vector fallback to avoid false substitution of unrelated policies.
    if (routing.features.hasExactCode && bm25Results.length === 0) {
      denseEntries = [];
    }
  }

  // 5. Candidate Ranking & Reciprocal Rank Fusion (RRF)
  let candidateList: Array<{
    title: string;
    text: string;
    score: number;
    retrievalSource: "dense" | "bm25" | "hybrid_rrf";
    id?: string;
    entryId?: string;
  }> = [];

  if (denseEntries.length > 0 && bm25Results.length > 0) {
    const fused: FusedCandidate[] = normalizeCandidates(denseEntries, bm25Results, {
      k: 60,
      denseWeight: 1.0,
      bm25Weight: 1.0,
    });

    // High-recall hybrid pool (top 20) -> rerank for precision -> top 6
    const recallPool = fused.slice(0, candidatePoolLimit).map((f) => ({
      title: f.title,
      text: f.text,
      score: f.rrfScore,
      rrfScore: f.rrfScore,
      id: f.id,
      entryId: f.entryId,
    }));
    const reranked = await rerankSearchResults(query, recallPool, limit);

    candidateList = reranked.entries.map((e) => ({
      title: (e.title as string) || "Knowledge Document",
      text: (e.text as string) || "",
      score: typeof e.combinedScore === "number" ? e.combinedScore : ((e.rrfScore as number) ?? e.score ?? 0),
      retrievalSource: "hybrid_rrf",
      id: e.id as string | undefined,
      entryId: e.entryId as string | undefined,
    }));
  } else if (denseEntries.length > 0) {
    const reranked = await rerankSearchResults(query, denseEntries, limit);
    candidateList = reranked.entries.map((e) => ({
      title: (e.title as string) || "Knowledge Document",
      text: (e.text as string) || "",
      score: typeof e.combinedScore === "number" ? e.combinedScore : (e.score ?? 0.5),
      retrievalSource: "dense",
      id: e.id as string | undefined,
      entryId: e.entryId as string | undefined,
    }));
  } else if (bm25Results.length > 0) {
    candidateList = bm25Results.slice(0, limit).map((b) => ({
      title: b.title,
      text: b.text,
      score: b.score,
      retrievalSource: "bm25",
      id: b.id,
      entryId: b.entryId,
    }));
  }

  // 5b. Exact Identifier & Section Reference Filtering
  // - Hard policy/error codes (e.g. TEST-POL-999999): strict literal match.
  // - Section / table-row references (e.g. "8.2" vs "A.8.2"):
  //     * Keep bare "8.2" distinct from prefixed "A.8.2".
  //     * For prefixed table refs like "A.8.24", also match row "8.24" inside an
  //       Annex/Table section chunk (e.g. "| 8.24 |" or '8.24="...').
  //     * Non-hard section refs boost/filter softly without wiping valid results.
  if (routing.features.hasExactCode && routing.features.extractedIdentifiers.length > 0) {
    const idRegexes = routing.features.extractedIdentifiers.map((id) => {
      const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?<![A-Za-z0-9.])${escaped}(?![A-Za-z0-9.])`, "i");
    });
    candidateList = candidateList.filter((c) => {
      const combined = `${c.title} ${c.text}`;
      return idRegexes.some((rx) => rx.test(combined));
    });
  } else if (
    routing.features.hasSectionRef &&
    routing.features.extractedSectionRefs.length > 0
  ) {
    const refs = routing.features.extractedSectionRefs;
    const isMatch = (text: string, ref: string): boolean => {
      const escaped = ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const strictRx = new RegExp(`(?<![A-Za-z0-9.])${escaped}(?![A-Za-z0-9.])`, "i");
      if (strictRx.test(text)) return true;

      // Prefixed reference like "A.8.24" -> allow unprefixed row "8.24" inside an Annex/Table chunk
      const prefixMatch = ref.match(/^([A-Z])\.(\d+(?:\.\d+)*)$/i);
      if (prefixMatch && prefixMatch[1] && prefixMatch[2]) {
        const prefix = prefixMatch[1];
        const bareNum = prefixMatch[2];
        const isAnnexTable =
          new RegExp(`annex\\s+${prefix}\\b|table\\s+${prefix}\\.`, "i").test(text) ||
          /Structured Table Headers:/i.test(text);
        if (isAnnexTable) {
          const escapedBare = bareNum.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const rowRx = new RegExp(`(?<![A-Za-z0-9.])${escapedBare}(?![A-Za-z0-9.])`);
          if (rowRx.test(text)) return true;
        }
      }
      return false;
    };

    const refFiltered = candidateList.filter((c) =>
      refs.some((ref) => isMatch(`${c.title} ${c.text}`, ref)),
    );
    if (refFiltered.length > 0) {
      candidateList = refFiltered;
    }
  }

  // 5c. Neighbour Chunk Expansion
  // When a retrieved chunk references a split section/entry, expand to include
  // adjacent chunks (order ± 1) from the same entry if not already present.
  try {
    const matchedIds = candidateList
      .map((c) => (c as { id?: string; entryId?: string }).id)
      .filter((id): id is string => Boolean(id && id.includes("_chunk_")));

    if (matchedIds.length > 0 && candidateList.length < limit + 2) {
      const corpusChunks: Array<{ id: string; entryId: string; title: string; text: string; order: number }> =
        await ctx.runQuery(internal.system.ai.rag.corpus.getTenantCorpus, {
          organizationId: orgId,
        });
      const existingTextSet = new Set(candidateList.map((c) => c.text));
      const byEntryOrder = new Map<string, { title: string; text: string }>();
      for (const ch of corpusChunks) {
        byEntryOrder.set(`${ch.entryId}::${ch.order}`, { title: ch.title, text: ch.text });
      }

      for (const c of [...candidateList]) {
        const meta = c as { entryId?: string; id?: string };
        if (!meta.entryId || !meta.id) continue;
        const orderMatch = meta.id.match(/_chunk_(\d+)$/);
        if (!orderMatch?.[1]) continue;
        const order = parseInt(orderMatch[1], 10);

        for (const neighborOrder of [order - 1, order + 1]) {
          if (neighborOrder < 0) continue;
          const neighbor = byEntryOrder.get(`${meta.entryId}::${neighborOrder}`);
          if (neighbor && !existingTextSet.has(neighbor.text) && neighbor.text.length > 10) {
            existingTextSet.add(neighbor.text);
            candidateList.push({
              title: neighbor.title,
              text: neighbor.text,
              score: Math.max(0.01, c.score * 0.85),
              retrievalSource: c.retrievalSource,
            });
            if (candidateList.length >= limit + 2) break;
          }
        }
        if (candidateList.length >= limit + 2) break;
      }
    }
  } catch (err) {
    console.warn("[UnifiedSearch] Neighbour chunk expansion skipped:", err);
  }

  if (candidateList.length === 0) {
    const noResult = "NO_RELEVANT_EVIDENCE: No relevant information was found in the knowledge base. State that you do not have specific information and offer to connect the customer with a human support specialist.";
    return {
      evidenceItems: [],
      formattedEvidenceText: noResult,
      finalResultText: noResult,
      effectiveStrategy,
      fromCache: false,
      denseCount: denseEntries.length,
      bm25Count: bm25Results.length,
      fusedCount: 0,
      fallbackUsed,
      fallbackReason,
    };
  }

  // 6. Format structured evidence items with citation anchors and content badges
  const evidenceItems: EvidenceItem[] = candidateList.map((entry, idx) => {
    // Knowledge-base content is untrusted. Strip recognized indirect prompt
    // injection attempts before it is returned to the agent as evidence.
    const { sanitized: text } = ModerationPipeline.sanitizeRetrievedDocument(
      entry.text || "",
    );
    let contentType: EvidenceItem["contentType"] = "prose";
    if (text.includes("Table:") || text.includes("Data Records:") || text.includes("|")) {
      contentType = "table";
    } else if (text.includes("Chart:") || text.includes("Plotted Data Points:") || text.includes("[CHART:")) {
      contentType = "chart";
    } else if (text.includes("Structured Record")) {
      contentType = "structured_data";
    }

    const sectionMatch = text.match(/\[Section:\s*([^\]]+)\]/i);
    const section = sectionMatch?.[1];

    const pageMatch = text.match(
      /(?:\[PDF\s+Page\s*[:#]?\s*(\d+)\]|\[Page\s*[:#]?\s*(\d+)\]|<!--\s*page:\s*(\d+)\s*-->|===+\s*Page\s+(\d+)\s*===+)/i,
    );
    const pageNumber = pageMatch
      ? parseInt(pageMatch[1] || pageMatch[2] || pageMatch[3] || pageMatch[4] || "1", 10)
      : undefined;

    const chunkMatch = text.match(/\[Chunk\s*[:#]?\s*([^\]]+)\]/i);
    const chunkId = chunkMatch?.[1] || `${entry.title || "doc"}_p${pageNumber ?? 1}_c${idx}`;

    return {
      evidenceId: `EVD-${idx + 1}`,
      sourceDoc: entry.title || "Knowledge Document",
      documentId: entry.title || "Knowledge Document",
      pageNumber,
      chunkId,
      contentType,
      section,
      score: entry.score,
      text,
      retrievalSource: entry.retrievalSource,
      governanceMetadata: extractGovernanceMetadata(text),
    };
  });

  // 6b. Deterministic Conflict Detection & Resolution across retrieved documents
  const conflictAnalysis = detectAndResolveConflicts(
    evidenceItems.map((e) => ({
      evidenceId: e.evidenceId,
      sourceDoc: e.sourceDoc,
      text: e.text,
      score: e.score,
      pageNumber: e.pageNumber,
      section: e.section,
      chunkId: e.chunkId,
      metadata: e.governanceMetadata,
    })),
  );

  const contextTitles = evidenceItems.map((e) => e.sourceDoc);

  const formattedEvidenceText = evidenceItems
    .map((e) => {
      const gov = e.governanceMetadata;
      const govTags = gov
        ? `${gov.status !== "active" ? `, Status: ${gov.status}` : ""}${gov.version ? `, Version: ${gov.version}` : ""}${gov.effectiveDate ? `, Effective: ${gov.effectiveDate}` : ""}${gov.sourcePriorityLabel ? `, Priority: ${gov.sourcePriorityLabel}` : ""}`
        : "";
      return `[Evidence ${e.evidenceId}] (Source: "${e.sourceDoc}"${e.pageNumber ? `, Page: ${e.pageNumber}` : ""}${e.section ? `, Section: "${e.section}"` : ""}${e.chunkId ? `, Chunk: "${e.chunkId}"` : ""}, Type: ${e.contentType}, Retrieval: ${e.retrievalSource}${govTags}):\n${e.text}`;
    })
    .join("\n\n---\n\n");

  const finalResultText = `Retrieved Knowledge Base Evidence:\n\n${formattedEvidenceText}${conflictAnalysis.guidanceBlock}\n\nInstructions: Answer the user's question directly and concisely strictly using the evidence above. Preserve exact figures, units, and conditions. Cite the source document in your answer (e.g. "[Source: ${evidenceItems[0]?.sourceDoc || "Knowledge Base"}]"). If the evidence does not contain the answer, say you do not have that specific information and offer escalation.`;

  // 7. Multi-tenant caching
  MultiTenantRetrievalCache.set(orgId, normalizedQuery, finalResultText, contextTitles);

  logAIOperation({
    event: "rag.search",
    organizationId: orgId,
    conversationId,
    threadId,
    latencyMs: Date.now() - startTime,
    details: {
      source,
      cacheHit: false,
      intent,
      requestedStrategy: routing.strategy,
      effectiveStrategy,
      routingConfidence: routing.confidence,
      routingReasons: routing.reasons,
      fallbackUsed,
      fallbackReason,
      denseCount: denseEntries.length,
      bm25Count: bm25Results.length,
      fusedCount: candidateList.length,
      evidenceTypes: evidenceItems.map((e) => e.contentType),
    },
  });

  return {
    evidenceItems,
    formattedEvidenceText,
    finalResultText,
    effectiveStrategy,
    fromCache: false,
    denseCount: denseEntries.length,
    bm25Count: bm25Results.length,
    fusedCount: candidateList.length,
    fallbackUsed,
    fallbackReason,
    conflictAnalysis,
  };
}
