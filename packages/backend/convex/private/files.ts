import { ConvexError, v, type Value } from "convex/values";
import {
  contentHashFromArrayBuffer,
  Entry,
  EntryId,
  vEntryId,
} from "@convex-dev/rag";
import { action, mutation, query, QueryCtx } from "../_generated/server";
import { extractTextContent } from "../lib/extractTextContent";
import rag, { getTieredNamespace, ragLarge } from "../system/ai/rag";
import { Id } from "../_generated/dataModel";
import { paginationOptsValidator } from "convex/server";
import { internal } from "../_generated/api";
import { TenantBM25Cache } from "../system/ai/rag/bm25";
import { MultiTenantRetrievalCache, SemanticAnswerKVCache } from "../system/ai/cache";
import {
  scanUploadForMalware,
  validateKnowledgeBaseUpload,
} from "../lib/uploadSecurity";
import {
  IncrementalRAGPipeline,
  DocumentManifestStore,
  ChunkEmbeddingCache,
} from "../system/ai/rag/incremental";

export const deleteFile = mutation({
  args: {
    entryId: vEntryId,
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();

    if (identity === null) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Identity not found",
      });
    }

    const orgId = identity.orgId as string;

    if (!orgId) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Organization not found",
      });
    }

    const [standardNamespace, largeNamespace] = await Promise.all([
      rag.getNamespace(ctx, { namespace: orgId }),
      ragLarge.getNamespace(ctx, {
        namespace: getTieredNamespace(orgId, "large"),
      }),
    ]);

    if (!standardNamespace && !largeNamespace) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Invalid namespace",
      });
    }

    const entry = await rag.getEntry(ctx, {
      entryId: args.entryId,
    });

    if (!entry) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Entry not found",
      });
    }

    if (entry.metadata?.uploadedBy !== orgId) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Invalid Organization ID",
      });
    }

    if (entry.metadata?.storageId) {
      await ctx.storage.delete(entry.metadata.storageId as Id<"_storage">);
    }

    await rag.deleteAsync(ctx, {
      entryId: args.entryId,
    });

    if (entry.key) {
      DocumentManifestStore.delete(orgId, entry.key);
      ChunkEmbeddingCache.pruneStale(
        orgId,
        DocumentManifestStore.getActiveChunkHashes(orgId),
      );
      await ctx.scheduler.runAfter(0, internal.system.ragManifests.deleteManifest, {
        organizationId: orgId,
        documentKey: entry.key,
      });
    }

    // Targeted cache invalidation: evict only entries referencing this document
    // across retrieval and semantic answer caches (L1 & L2), keeping unrelated entries warm.
    const docKey = entry.key || entry.title || "";
    TenantBM25Cache.invalidate(orgId);
    if (docKey) {
      MultiTenantRetrievalCache.invalidateByDocument(orgId, docKey);
      await ctx.scheduler.runAfter(0, internal.system.cache.invalidateByDocument, {
        organizationId: orgId,
        documentKey: docKey,
      });
    } else {
      MultiTenantRetrievalCache.invalidateOrg(orgId);
      await ctx.scheduler.runAfter(0, internal.system.cache.invalidateOrgCache, {
        organizationId: orgId,
      });
    }
    SemanticAnswerKVCache.invalidateOrg(orgId);
  },
});

export const addFile = action({
  args: {
    filename: v.string(),
    mimeType: v.string(),
    bytes: v.bytes(),
    category: v.optional(v.string()),
    version: v.optional(v.string()),
    effectiveDate: v.optional(v.string()),
    sourcePriority: v.optional(
      v.union(
        v.literal("official"),
        v.literal("internal"),
        v.literal("community"),
      ),
    ),
    documentStatus: v.optional(
      v.union(
        v.literal("active"),
        v.literal("superseded"),
        v.literal("archived"),
        v.literal("draft"),
      ),
    ),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();

    if (identity === null) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Identity not found",
      });
    }

    const orgId = identity.orgId as string;

    if (!orgId) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Organization not found",
      });
    }

    const subscription = await ctx.runQuery(
      internal.system.subscriptions.getByOrganizationId,
      {
        organizationId: orgId,
      },
    );

    if (subscription?.status !== "active") {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "Missing subscription",
      });
    }

    if (args.category && args.category.trim().length > 80) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "Category exceeds permitted length",
      });
    }

    const { bytes, category } = args;
    // Client MIME types and filenames are untrusted. Validate content and scan
    // before admitting into rate-limited AI extraction or storing in Convex storage.
    const { filename, mimeType } = validateKnowledgeBaseUpload(
      args.filename,
      bytes,
    );
    await scanUploadForMalware(bytes, filename, mimeType);

    const admission = await ctx.runMutation(
      internal.system.rateLimits.checkAndAdmit,
      {
        organizationId: orgId,
        estimatedTokens: 4000,
        isExpensiveOp: true,
      },
    );
    if (!admission.allowed) {
      throw new ConvexError({
        code: "RATE_LIMITED",
        message: "Upload rate limit reached. Please wait and try again.",
      });
    }

    let actualTokensUsed = 0;
    try {
      const blob = new Blob([bytes], { type: mimeType });

      const storageId = await ctx.storage.store(blob);

      let text: string;
      let entryId: EntryId;
      let created: boolean;
      let replacedEntry: Entry<Record<string, Value>, Record<string, Value>> | null =
        null;

      try {
        text = await extractTextContent(ctx, {
          storageId,
          filename,
          bytes,
          mimeType,
        });

        // Hydrate persisted manifest across Convex cold starts before diffing
        const persistedManifest = await ctx.runQuery(
          internal.system.ragManifests.getManifest,
          { organizationId: orgId, documentKey: filename },
        );
        if (persistedManifest && !DocumentManifestStore.get(orgId, filename)) {
          DocumentManifestStore.save({
            organizationId: persistedManifest.organizationId,
            documentKey: persistedManifest.documentKey,
            version: persistedManifest.version,
            documentHash: persistedManifest.documentHash,
            totalPages: persistedManifest.totalPages,
            totalChunks: persistedManifest.totalChunks,
            updatedAt: persistedManifest.updatedAt,
            pages: persistedManifest.pages,
          });
        }

        // Incremental processing: Page-aware diffing, structure-aware chunking,
        // and selective embedding generation. Unchanged chunks have pre-computed
        // embeddings attached so @convex-dev/rag skips embedMany completely.
        const incrementalResult = await IncrementalRAGPipeline.processDocument(
          text,
          {
            organizationId: orgId,
            documentKey: filename,
            filename,
            mimeType,
          },
        );
        actualTokensUsed = Math.max(500, Math.ceil(text.length / 4));

        const inputChunks = IncrementalRAGPipeline.toRAGInputChunks(
          incrementalResult.chunks,
        );

        const targetNamespace =
          incrementalResult.targetNamespace ??
          getTieredNamespace(orgId, incrementalResult.tier ?? "small");
        const targetRag =
          incrementalResult.tier === "large" ? ragLarge : rag;
        const result = await targetRag.add(ctx as any, {
          // SUPER IMPORTANT: What search space to add this to. You cannot search across namespaces,
          // If not added, it will be considered global (we do not want this)
          namespace: targetNamespace,
          chunks: inputChunks,
          key: filename,
          title: filename,
          metadata: {
            storageId, // Important for file deletion
            uploadedBy: orgId, // Important for deletion
            filename,
            category: category ?? null,
            version: args.version?.trim() || "1.0",
            effectiveDate: args.effectiveDate?.trim() || null,
            sourcePriority: args.sourcePriority ?? "internal",
            documentStatus: args.documentStatus ?? "active",
            updatedAt: Date.now(),
          } as EntryMetadata,
          contentHash: incrementalResult.documentHash,
        });
        entryId = result.entryId;
        created = result.created;
        replacedEntry = result.replacedEntry;

        // Atomic version switch: persist manifest ONLY after vector upsert succeeds
        const latestManifest = DocumentManifestStore.get(orgId, filename);
        if (latestManifest) {
          await ctx.runMutation(internal.system.ragManifests.saveManifest, {
            organizationId: orgId,
            documentKey: filename,
            documentHash: latestManifest.documentHash,
            totalPages: latestManifest.totalPages,
            totalChunks: latestManifest.totalChunks,
            pages: latestManifest.pages,
          });

          // Event coalescing (5s debounce): collapse rapid back-to-back updates
          // into a single post-ingest manifest/cache reconciliation job.
          await ctx.runMutation(internal.system.jobs.enqueueJob, {
            organizationId: orgId,
            jobType: "document_ingestion",
            idempotencyKey: `ingest:${orgId}:${filename}:${latestManifest.documentHash}`,
            payload: JSON.stringify({
              documentKey: filename,
              contentHash: latestManifest.documentHash,
            }),
            delayMs: 5000,
          });
        }
      } catch (err) {
        // If extraction or indexing fails, clean up the orphaned storage object
        // so it doesn't leak in Convex file storage.
        console.error(
          "[addFile] Extraction/indexing failed; deleting orphaned storage object:",
          err,
        );
        try {
          await ctx.storage.delete(storageId);
        } catch (cleanupErr) {
          console.error(
            "[addFile] Failed to clean up orphaned storage:",
            cleanupErr,
          );
        }
        throw new ConvexError({
          code: "BAD_REQUEST",
          message: "Failed to process file. Please try again or contact support.",
        });
      }

      if (!created) {
        // Duplicate detected via contentHash — the new storage blob is redundant.
        // Delete it and return the existing entry without a URL (storage was removed).
        console.debug("entry already exists, skipping upload metadata");
        await ctx.storage.delete(storageId);
        return {
          url: null,
          entryId,
        };
      }

      // If an existing version was replaced, clean up its prior storage blob
      if (
        replacedEntry?.metadata?.storageId &&
        replacedEntry.metadata.storageId !== storageId
      ) {
        try {
          await ctx.storage.delete(
            replacedEntry.metadata.storageId as Id<"_storage">,
          );
        } catch (cleanupErr) {
          console.warn(
            "[addFile] Failed to clean up previous storage blob:",
            cleanupErr,
          );
        }
      }

      // Invalidate BM25 index and target only entries referencing this document
      // when updating an existing file; for brand-new files also flush org caches
      // so previously empty/negative results pick up the new document immediately.
      TenantBM25Cache.invalidate(orgId);
      SemanticAnswerKVCache.invalidateOrg(orgId);
      if (replacedEntry) {
        MultiTenantRetrievalCache.invalidateByDocument(orgId, filename);
        await ctx.runMutation(internal.system.cache.invalidateByDocument, {
          organizationId: orgId,
          documentKey: filename,
        });
      } else {
        MultiTenantRetrievalCache.invalidateOrg(orgId);
        await ctx.runMutation(internal.system.cache.invalidateOrgCache, {
          organizationId: orgId,
        });
      }

      return {
        url: await ctx.storage.getUrl(storageId),
        entryId,
      };
    } finally {
      await ctx.runMutation(internal.system.rateLimits.reconcileTokens, {
        organizationId: orgId,
        estimatedTokensReserved: 4000,
        actualTokensUsed,
      });
    }
  },
});

export const list = query({
  args: {
    category: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();

    if (identity === null) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Identity not found",
      });
    }

    const orgId = identity.orgId as string;

    if (!orgId) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Organization not found",
      });
    }

    const [standardNamespace, largeNamespace] = await Promise.all([
      rag.getNamespace(ctx, { namespace: orgId }),
      ragLarge.getNamespace(ctx, {
        namespace: getTieredNamespace(orgId, "large"),
      }),
    ]);

    if (!standardNamespace && !largeNamespace) {
      return { page: [], isDone: true, continueCursor: "" };
    }

    const primaryResults = standardNamespace
      ? await rag.list(ctx, {
          namespaceId: standardNamespace.namespaceId,
          paginationOpts: args.paginationOpts,
        })
      : await ragLarge.list(ctx, {
          namespaceId: largeNamespace!.namespaceId,
          paginationOpts: args.paginationOpts,
        });

    let combinedEntries = primaryResults.page;
    if (
      standardNamespace &&
      largeNamespace &&
      args.paginationOpts.cursor === null
    ) {
      const largeResults = await ragLarge.list(ctx, {
        namespaceId: largeNamespace.namespaceId,
        paginationOpts: { numItems: 100, cursor: null },
      });
      combinedEntries = [...combinedEntries, ...largeResults.page];
    }

    const files = await Promise.all(
      combinedEntries
        .filter((entry) => entry.metadata?.uploadedBy === orgId)
        .map((entry) => convertEntryToPublicFile(ctx, entry)),
    );

    const filteredFiles = args.category
      ? files.filter((file) => file.category === args.category)
      : files;

    return {
      page: filteredFiles,
      isDone: primaryResults.isDone,
      continueCursor: primaryResults.continueCursor,
    };
  },
});

export type PublicFile = {
  id: EntryId;
  name: string;
  type: string;
  size: string;
  status: "ready" | "processing" | "error";
  url: string | null;
  category?: string;
};

type EntryMetadata = {
  storageId: Id<"_storage">;
  uploadedBy: string;
  filename: string;
  category: string | null;
};

async function convertEntryToPublicFile(
  ctx: QueryCtx,
  entry: Entry,
): Promise<PublicFile> {
  const metadata = entry.metadata as EntryMetadata | undefined;
  const storageId = metadata?.storageId;

  let fileSize = "unknown";

  if (storageId) {
    try {
      const storageMetadata = await ctx.db.system.get(storageId);
      if (storageMetadata) {
        fileSize = formatFileSize(storageMetadata.size);
      }
    } catch (error) {
      console.error("Failed to get storage metadata: ", error);
    }
  }

  const filename = entry.key || "Unknown";
  const extension = filename.split(".").pop()?.toLowerCase() || "txt";

  let status: "ready" | "processing" | "error" = "error";
  if (entry.status === "ready") {
    status = "ready";
  } else if (entry.status === "pending") {
    status = "processing";
  }

  const url = storageId ? await ctx.storage.getUrl(storageId) : null;

  return {
    id: entry.entryId,
    name: filename,
    type: extension,
    size: fileSize,
    status,
    url,
    category: metadata?.category || undefined,
  };
}

function formatFileSize(bytes: number): string {
  if (bytes === 0) {
    return "0 B";
  }

  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));

  return `${Number.parseFloat((bytes / k ** i).toFixed(1))} ${sizes[i]}`;
}
