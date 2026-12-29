import { v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";

const STALE_SUPERSEDED_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export const getManifest = internalQuery({
  args: {
    organizationId: v.string(),
    documentKey: v.string(),
  },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("documentManifests")
      .withIndex("by_org_and_doc", (q) =>
        q
          .eq("organizationId", args.organizationId)
          .eq("documentKey", args.documentKey),
      )
      .first();
  },
});

export const saveManifest = internalMutation({
  args: {
    organizationId: v.string(),
    documentKey: v.string(),
    documentHash: v.string(),
    totalPages: v.number(),
    totalChunks: v.number(),
    pages: v.array(
      v.object({
        pageNumber: v.number(),
        pageHash: v.string(),
        chunkHashes: v.array(v.string()),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const existing = await ctx.db
      .query("documentManifests")
      .withIndex("by_org_and_doc", (q) =>
        q
          .eq("organizationId", args.organizationId)
          .eq("documentKey", args.documentKey),
      )
      .first();

    if (existing) {
      // Idempotency guard: if content hash is unchanged, touch timestamp without bumping version
      if (existing.documentHash === args.documentHash) {
        await ctx.db.patch(existing._id, {
          status: "active",
          updatedAt: now,
        });
        return { manifestId: existing._id, version: existing.version, updated: false };
      }

      const nextVersion = existing.version + 1;
      await ctx.db.patch(existing._id, {
        version: nextVersion,
        documentHash: args.documentHash,
        totalPages: args.totalPages,
        totalChunks: args.totalChunks,
        pages: args.pages,
        status: "active",
        updatedAt: now,
      });
      return { manifestId: existing._id, version: nextVersion, updated: true };
    }

    const manifestId = await ctx.db.insert("documentManifests", {
      organizationId: args.organizationId,
      documentKey: args.documentKey,
      version: 1,
      documentHash: args.documentHash,
      totalPages: args.totalPages,
      totalChunks: args.totalChunks,
      pages: args.pages,
      status: "active",
      updatedAt: now,
    });

    return { manifestId, version: 1, updated: true };
  },
});

export const deleteManifest = internalMutation({
  args: {
    organizationId: v.string(),
    documentKey: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("documentManifests")
      .withIndex("by_org_and_doc", (q) =>
        q
          .eq("organizationId", args.organizationId)
          .eq("documentKey", args.documentKey),
      )
      .first();

    if (existing) {
      await ctx.db.delete(existing._id);
      return { deleted: true };
    }
    return { deleted: false };
  },
});

/**
 * Periodic reconciliation job: removes superseded manifests older than 30 days
 * to keep storage bounded without affecting active document versions.
 */
export const reconcileStaleManifests = internalMutation({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const cutoff = Date.now() - STALE_SUPERSEDED_TTL_MS;
    const maxScan = Math.min(args.limit ?? 200, 500);
    const manifests = await ctx.db.query("documentManifests").take(maxScan);

    let removedCount = 0;
    for (const m of manifests) {
      if (m.status === "superseded" && m.updatedAt < cutoff) {
        await ctx.db.delete(m._id);
        removedCount++;
      }
    }

    return { scanned: manifests.length, removedCount };
  },
});
