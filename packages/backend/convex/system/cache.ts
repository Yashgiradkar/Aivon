import { v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";
import { SemanticCacheLogic } from "./ai/cache/semanticCache";

export const lookupSemanticCache = internalQuery({
  args: {
    organizationId: v.string(),
    queryText: v.string(),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const normalized = SemanticCacheLogic.normalizeQuery(args.queryText);
    const queryHash = SemanticCacheLogic.hashQuery(normalized);

    // Query active unexpired cache records for this organization and query hash
    const match = await ctx.db
      .query("semanticAnswerCache")
      .withIndex("by_org_and_query_hash", (q) =>
        q.eq("organizationId", args.organizationId).eq("queryHash", queryHash)
      )
      .first();

    if (!match || match.expiresAt <= now) {
      return null;
    }

    return {
      cacheId: match._id,
      response: match.response,
      evidenceReferences: match.evidenceIds,
      canonicalQuery: match.canonicalQuery,
      model: match.model,
    };
  },
});

export const recordSemanticCacheEntry = internalMutation({
  args: {
    organizationId: v.string(),
    canonicalQuery: v.string(),
    response: v.string(),
    evidenceReferences: v.array(v.string()),
    sourceDocuments: v.optional(v.array(v.string())),
    model: v.string(),
    knowledgeVersion: v.optional(v.string()),
    ttlMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const ttl = args.ttlMs ?? SemanticCacheLogic.DEFAULT_TTL_MS;
    const normalized = SemanticCacheLogic.normalizeQuery(args.canonicalQuery);
    const queryHash = SemanticCacheLogic.hashQuery(normalized);
    const resolvedSourceDocs = Array.from(
      new Set(
        (args.sourceDocuments && args.sourceDocuments.length > 0
          ? args.sourceDocuments
          : args.evidenceReferences
        )
          .map((d) => d.trim())
          .filter(Boolean),
      ),
    );

    const existing = await ctx.db
      .query("semanticAnswerCache")
      .withIndex("by_org_and_query_hash", (q) =>
        q.eq("organizationId", args.organizationId).eq("queryHash", queryHash)
      )
      .first();

    if (existing) {
      await ctx.db.patch(existing._id, {
        response: args.response,
        evidenceIds: args.evidenceReferences,
        sourceDocuments: resolvedSourceDocs,
        model: args.model,
        knowledgeVersion: args.knowledgeVersion ?? "1",
        lastAccessedAt: now,
        expiresAt: now + ttl,
      });
      return existing._id;
    }

    return await ctx.db.insert("semanticAnswerCache", {
      organizationId: args.organizationId,
      canonicalQuery: args.canonicalQuery,
      queryHash,
      response: args.response,
      evidenceIds: args.evidenceReferences,
      sourceDocuments: resolvedSourceDocs,
      model: args.model,
      knowledgeVersion: args.knowledgeVersion ?? "1",
      hitCount: 0,
      lastAccessedAt: now,
      expiresAt: now + ttl,
      createdAt: now,
    });
  },
});

export const recordCacheHit = internalMutation({
  args: {
    cacheId: v.id("semanticAnswerCache"),
  },
  handler: async (ctx, args) => {
    const entry = await ctx.db.get(args.cacheId);
    if (entry) {
      await ctx.db.patch(args.cacheId, {
        hitCount: entry.hitCount + 1,
        lastAccessedAt: Date.now(),
      });
    }
  },
});

export const invalidateByDocument = internalMutation({
  args: {
    organizationId: v.string(),
    documentKey: v.string(),
  },
  handler: async (ctx, args) => {
    const target = args.documentKey.trim().toLowerCase();
    if (!target) {
      return { deletedCount: 0, retainedCount: 0 };
    }

    const records = await ctx.db
      .query("semanticAnswerCache")
      .withIndex("by_org_and_expires", (q) => q.eq("organizationId", args.organizationId))
      .collect();

    let deletedCount = 0;
    let retainedCount = 0;

    for (const record of records) {
      const refs = [...(record.sourceDocuments ?? []), ...(record.evidenceIds ?? [])];
      // Safety net: legacy rows with no tracked references are evicted so stale
      // answers are never served after a document update/deletion.
      const isUntrackedLegacy = refs.length === 0;
      const matchesDoc = refs.some((ref) => {
        const lower = ref.toLowerCase();
        return lower === target || lower.includes(target);
      });

      if (isUntrackedLegacy || matchesDoc) {
        await ctx.db.delete(record._id);
        deletedCount++;
      } else {
        retainedCount++;
      }
    }

    return { deletedCount, retainedCount };
  },
});

export const invalidateOrgCache = internalMutation({
  args: {
    organizationId: v.string(),
  },
  handler: async (ctx, args) => {
    const records = await ctx.db
      .query("semanticAnswerCache")
      .withIndex("by_org_and_expires", (q) => q.eq("organizationId", args.organizationId))
      .collect();

    for (const record of records) {
      await ctx.db.delete(record._id);
    }
    return { deletedCount: records.length };
  },
});

/**
 * Periodic cache maintenance: deletes expired semanticAnswerCache rows in
 * bounded batches so storage and index size stay lean.
 */
export const pruneExpiredCache = internalMutation({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const maxScan = Math.min(args.limit ?? 250, 500);
    const rows = await ctx.db.query("semanticAnswerCache").take(maxScan);

    let deletedCount = 0;
    for (const row of rows) {
      if (row.expiresAt <= now) {
        await ctx.db.delete(row._id);
        deletedCount++;
      }
    }

    return { scanned: rows.length, deletedCount };
  },
});
