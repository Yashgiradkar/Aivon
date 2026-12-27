import { ConvexError, v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "../_generated/server";
import { internal, components } from "../_generated/api";
import { saveMessage } from "@convex-dev/agent";
import {
  executeUnifiedRetrieval,
  detectAmbiguousVoiceIdentifier,
} from "./ai/rag/unifiedSearch";
import { AuditMiddleware } from "./ai/observability/auditMiddleware";
import { Id } from "../_generated/dataModel";
import {
  isSafeOrganizationId,
  looksLikeConvexId,
  MAX_PROMPT_LENGTH,
  MAX_TRANSCRIPT_MESSAGES,
} from "../lib/requestSecurity";

// ---------------------------------------------------------------------------
// Spoken response formatter: removes raw markdown, tables, and bracketed links
// so ElevenLabs TTS produces fluid, natural speech.
// ---------------------------------------------------------------------------
function formatForSpeech(text: string): string {
  return (
    text
      // Remove markdown links [text](url) -> text
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      // Remove standalone citations [Source: ...]
      .replace(/\[Source:[^\]]+\]/gi, "")
      // Remove markdown headers
      .replace(/#{1,6}\s+/g, "")
      // Remove bold/italics
      .replace(/(\*\*|\*|__|_)/g, "")
      // Remove code fences
      .replace(/```[\s\S]*?```/g, "")
      // Remove table pipes
      .replace(/\|/g, " ")
      // Collapse excess whitespace
      .replace(/\s+/g, " ")
      .trim()
  );
}

export { formatForSpeech };

// ---------------------------------------------------------------------------
// Internal action: execute Multi-Agent Voice Orchestration with speech formatting
// ---------------------------------------------------------------------------
export const executeVoiceOrchestration = internalAction({
  args: {
    organizationId: v.string(),
    query: v.string(),
    conversationId: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<string> => {
    if (
      !isSafeOrganizationId(args.organizationId) ||
      args.query.length > MAX_PROMPT_LENGTH
    ) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "Voice request is invalid",
      });
    }

    const traceId = AuditMiddleware.generateTraceId("voice");
    AuditMiddleware.startTrace(ctx, {
      traceId,
      organizationId: args.organizationId,
      channel: "voice",
      promptLength: args.query.length,
    });

    // 1. Spoken policy number ambiguity detection
    const ambiguity = detectAmbiguousVoiceIdentifier(args.query);
    if (ambiguity.isAmbiguous && ambiguity.suggestedClarification) {
      return ambiguity.suggestedClarification;
    }

    // 2. Bind the voice call to a real conversation before querying tenant data.
    let conversation: {
      _id: Id<"conversations">;
      organizationId: string;
      threadId: string;
      contactSessionId: Id<"contactSessions">;
    } | null = null;
    if (args.conversationId) {
      if (!looksLikeConvexId(args.conversationId)) {
        throw new ConvexError({
          code: "BAD_REQUEST",
          message: "Voice conversation is invalid",
        });
      }
      conversation = await ctx.runQuery(internal.system.conversations.getOne, {
        conversationId: args.conversationId as Id<"conversations">,
      });
      if (
        !conversation ||
        conversation.organizationId !== args.organizationId
      ) {
        throw new ConvexError({
          code: "UNAUTHORIZED",
          message: "Voice conversation organization mismatch",
        });
      }
    }

    // 3. If conversationId is valid, orchestrate through multi-agent orchestration layer
    if (conversation) {
      try {
        const { orchestrateConversationTurn } =
          await import("./ai/orchestration");
        const orchestrationResult = await orchestrateConversationTurn(ctx, {
          organizationId: args.organizationId,
          conversationId: conversation._id,
          threadId: conversation.threadId,
          contactSessionId: conversation.contactSessionId,
          prompt: args.query,
          channel: "voice",
          maxBudgetMs: 8000,
        });

        if (orchestrationResult.responseMessage) {
          const spoken = formatForSpeech(orchestrationResult.responseMessage);
          AuditMiddleware.recordTTSSynthesis(ctx, {
            traceId,
            organizationId: args.organizationId,
            conversationId: conversation._id,
            provider: "elevenlabs",
            speechTextLength: spoken.length,
          });
          return spoken;
        }
      } catch (err) {
        console.warn(
          "[VoiceOrchestration] Multi-agent orchestration fallback:",
          err,
        );
      }
    } else {
      return "I need an active support conversation before I can look up account or knowledge-base details.";
    }

    // 3. Fallback to unified hybrid retrieval for the bound conversation only
    const result = await executeUnifiedRetrieval(ctx, {
      organizationId: args.organizationId,
      query: args.query,
      limit: 3,
      source: "voice",
    });

    if (result.evidenceItems.length === 0) {
      return "I could not find specific details about that in our knowledge base. Would you like me to connect you with a human support specialist?";
    }

    const bestText = result.evidenceItems.map((e) => e.text).join(". ");
    const spoken = formatForSpeech(bestText);

    AuditMiddleware.recordLineage(ctx, {
      organizationId: args.organizationId,
      traceId,
      conversationId: conversation?._id,
      channel: "voice",
      userQuery: args.query,
      effectiveStrategy: result.effectiveStrategy,
      retrievedEvidence: result.evidenceItems.map((item, idx) => ({
        evidenceId: item.evidenceId || `EVD-${idx + 1}`,
        documentId: item.documentId || item.sourceDoc,
        documentName: item.sourceDoc,
        pageNumber: item.pageNumber,
        section: item.section,
        chunkId: item.chunkId,
        contentType: item.contentType,
        score: item.score,
        snippet: item.text,
        retrievalSource: item.retrievalSource || "hybrid_rrf",
      })),
      generatedResponse: bestText,
      speechFormattedResponse: spoken,
      model: "gpt-4o-mini",
      voiceMetadata: {
        provider: "elevenlabs",
      },
      latencyMs: 120,
      tokensUsed: 150,
      hasEvidence: result.evidenceItems.length > 0,
    });

    AuditMiddleware.recordTTSSynthesis(ctx, {
      traceId,
      organizationId: args.organizationId,
      conversationId: conversation?._id,
      provider: "elevenlabs",
      speechTextLength: spoken.length,
    });

    return (
      spoken ||
      "I found relevant information in our knowledge base, but I cannot summarize it right now."
    );
  },
});

// ---------------------------------------------------------------------------
// Internal action: execute RAG search for voice assistant with unified hybrid routing & ambiguity detection
// ---------------------------------------------------------------------------
export const executeVoiceSearch = internalAction({
  args: {
    organizationId: v.string(),
    query: v.string(),
    conversationId: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<string> => {
    if (
      !isSafeOrganizationId(args.organizationId) ||
      args.query.length > MAX_PROMPT_LENGTH
    ) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "Voice search request is invalid",
      });
    }

    if (!args.conversationId || !looksLikeConvexId(args.conversationId)) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "Voice search requires a conversation",
      });
    }

    const conversation = await ctx.runQuery(
      internal.system.conversations.getOne,
      { conversationId: args.conversationId as Id<"conversations"> },
    );
    if (!conversation || conversation.organizationId !== args.organizationId) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Voice conversation organization mismatch",
      });
    }

    const traceId = AuditMiddleware.generateTraceId("voice");
    AuditMiddleware.startTrace(ctx, {
      traceId,
      organizationId: args.organizationId,
      channel: "voice",
      promptLength: args.query.length,
    });

    // 1. Spoken policy number ambiguity detection
    const ambiguity = detectAmbiguousVoiceIdentifier(args.query);
    if (ambiguity.isAmbiguous && ambiguity.suggestedClarification) {
      return ambiguity.suggestedClarification;
    }

    // 2. Execute unified multi-format hybrid retrieval (same as chat)
    const result = await executeUnifiedRetrieval(ctx, {
      organizationId: args.organizationId,
      query: args.query,
      limit: 3,
      source: "voice",
    });

    if (result.evidenceItems.length === 0) {
      return "I could not find specific details about that in our knowledge base. Would you like me to connect you with a human support specialist?";
    }

    const bestText = result.evidenceItems.map((e) => e.text).join(". ");
    const spoken = formatForSpeech(bestText);

    return (
      spoken ||
      "I found relevant information in our knowledge base, but I cannot summarize it right now."
    );
  },
});

// ---------------------------------------------------------------------------
// Internal mutation: persist voice transcript messages into conversation thread
// ---------------------------------------------------------------------------
export const recordVoiceTranscript = internalMutation({
  args: {
    conversationId: v.id("conversations"),
    transcriptMessages: v.array(
      v.object({
        role: v.union(v.literal("user"), v.literal("assistant")),
        text: v.string(),
      }),
    ),
    vapiCallId: v.optional(v.string()),
    durationSeconds: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) return;
    if (args.transcriptMessages.length > MAX_TRANSCRIPT_MESSAGES) return;

    let lastText = "";
    let lastRole = "assistant";
    const now = Date.now();

    for (const msg of args.transcriptMessages) {
      if (!msg.text || !msg.text.trim()) continue;
      lastText = msg.text.trim().slice(0, MAX_PROMPT_LENGTH);
      lastRole = msg.role;

      // Persist to agent thread
      await saveMessage(ctx, components.agent, {
        threadId: conversation.threadId,
        message: {
          role: msg.role,
          content: lastText,
        },
      });
    }

    if (lastText) {
      await ctx.db.patch(args.conversationId, {
        lastMessageText: `[Voice Call] ${lastText}`,
        lastMessageRole: lastRole,
        lastMessageAt: now,
      });
    }

    if (args.vapiCallId) {
      const existingCall = await ctx.db
        .query("supportCalls")
        .withIndex("by_vapi_call_id", (q) =>
          q.eq("vapiCallId", args.vapiCallId),
        )
        .first();
      const summary = lastText
        ? args.transcriptMessages
            .slice(-4)
            .map((m) => `${m.role === "assistant" ? "AI" : "Customer"}: ${m.text}`)
            .join(" | ")
            .slice(0, 500)
        : undefined;

      if (existingCall && existingCall.conversationId === args.conversationId) {
        await ctx.db.patch(existingCall._id, {
          status: "ended",
          endedAt: now,
          durationSeconds:
            args.durationSeconds ??
            Math.max(0, Math.round((now - existingCall.startedAt) / 1000)),
          ...(summary ? { transcriptSummary: summary } : {}),
        });
      } else {
        await ctx.db.insert("supportCalls", {
          organizationId: conversation.organizationId,
          conversationId: args.conversationId,
          contactSessionId: conversation.contactSessionId,
          agentId: "AI Voice Assistant",
          vapiCallId: args.vapiCallId,
          status: "ended",
          startedAt: args.durationSeconds
            ? now - Math.round(args.durationSeconds * 1000)
            : now,
          endedAt: now,
          durationSeconds: args.durationSeconds,
          ...(summary ? { transcriptSummary: summary } : {}),
        });
      }
    }
  },
});

// ---------------------------------------------------------------------------
// Internal mutation: track live AI voice call status in supportCalls
// ---------------------------------------------------------------------------
export const upsertVoiceCallStatus = internalMutation({
  args: {
    conversationId: v.id("conversations"),
    vapiCallId: v.string(),
    status: v.union(
      v.literal("initiating"),
      v.literal("ringing"),
      v.literal("in_progress"),
      v.literal("ended"),
      v.literal("failed"),
    ),
    durationSeconds: v.optional(v.number()),
    controlUrl: v.optional(v.string()),
    listenUrl: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) return;

    const now = Date.now();
    const existingCall = await ctx.db
      .query("supportCalls")
      .withIndex("by_vapi_call_id", (q) => q.eq("vapiCallId", args.vapiCallId))
      .first();

    if (existingCall && existingCall.conversationId === args.conversationId) {
      const isTerminal = args.status === "ended" || args.status === "failed";
      await ctx.db.patch(existingCall._id, {
        status: args.status,
        ...(args.controlUrl ? { controlUrl: args.controlUrl } : {}),
        ...(args.listenUrl ? { listenUrl: args.listenUrl } : {}),
        ...(args.status === "in_progress" && !existingCall.connectedAt
          ? { connectedAt: now }
          : {}),
        ...(isTerminal ? { endedAt: now } : {}),
        ...(isTerminal
          ? {
              durationSeconds:
                args.durationSeconds ??
                Math.max(
                  0,
                  Math.round(
                    (now - (existingCall.connectedAt ?? existingCall.startedAt)) /
                      1000,
                  ),
                ),
            }
          : {}),
      });
      return;
    }

    await ctx.db.insert("supportCalls", {
      organizationId: conversation.organizationId,
      conversationId: args.conversationId,
      contactSessionId: conversation.contactSessionId,
      agentId: "AI Voice Assistant",
      vapiCallId: args.vapiCallId,
      status: args.status,
      startedAt: now,
      handoffState: "ai",
      assistantMuted: false,
      ...(args.controlUrl ? { controlUrl: args.controlUrl } : {}),
      ...(args.listenUrl ? { listenUrl: args.listenUrl } : {}),
      ...(args.status === "in_progress" ? { connectedAt: now } : {}),
      ...(args.status === "ended" || args.status === "failed"
        ? { endedAt: now, durationSeconds: args.durationSeconds ?? 0 }
        : {}),
    });
  },
});

export const getCallForControl = internalQuery({
  args: { callId: v.id("supportCalls") },
  handler: async (ctx, args) => ctx.db.get(args.callId),
});

// ---------------------------------------------------------------------------
// Internal mutation: escalate a live Vapi voice call into supportQueue and
// link the active supportCalls record so operators get instant takeover UI.
// ---------------------------------------------------------------------------
export const escalateVoiceCall = internalMutation({
  args: {
    organizationId: v.string(),
    conversationId: v.id("conversations"),
    vapiCallId: v.optional(v.string()),
    controlUrl: v.optional(v.string()),
    listenUrl: v.optional(v.string()),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation || conversation.organizationId !== args.organizationId) {
      return { escalated: false, reason: "Conversation mismatch" };
    }

    const contactSession = await ctx.db.get(conversation.contactSessionId);
    if (!contactSession) {
      return { escalated: false, reason: "Contact session not found" };
    }

    const now = Date.now();
    await ctx.db.patch(conversation._id, {
      status: "escalated",
      lastMessageText: args.reason
        ? `[Voice Escalation] ${args.reason.slice(0, 200)}`
        : "[Voice Escalation] Customer requested a human specialist.",
      lastMessageRole: "assistant",
      lastMessageAt: now,
    });

    // Reuse existing active queue entry for this conversation or session
    const byConversation = await ctx.db
      .query("supportQueue")
      .withIndex("by_conversation_id", (q) =>
        q.eq("conversationId", conversation._id),
      )
      .collect();
    const isActive = (s: string) =>
      s === "waiting" ||
      s === "offered" ||
      s === "accepted" ||
      s === "connecting" ||
      s === "connected";

    let queueEntryId = byConversation.find((e) => isActive(e.status))?._id;
    let position = 1;

    if (!queueEntryId) {
      const waitingEntries = await ctx.db
        .query("supportQueue")
        .withIndex("by_organization_id_and_status", (q) =>
          q.eq("organizationId", args.organizationId).eq("status", "waiting"),
        )
        .collect();
      position = waitingEntries.length + 1;

      queueEntryId = await ctx.db.insert("supportQueue", {
        organizationId: args.organizationId,
        conversationId: conversation._id,
        contactSessionId: contactSession._id,
        customerName: contactSession.name,
        customerEmail: contactSession.email,
        ...(contactSession.phone ? { customerPhone: contactSession.phone } : {}),
        status: "waiting",
        priority: "urgent",
        position,
        joinedAt: now,
        estimatedWaitSeconds: position * 180,
        lastSeenAt: now,
        isCallback: false,
        ...(args.reason ? { aiSummary: args.reason.slice(0, 500) } : {}),
      });

      await ctx.scheduler.runAfter(0, internal.system.queue.generateSummary, {
        queueEntryId,
        conversationId: conversation._id,
      });
      await ctx.scheduler.runAfter(0, internal.system.queue.matchAndAssign, {
        organizationId: args.organizationId,
      });
    }

    // Link or create the live supportCalls record with controlUrl/listenUrl
    const existingCall = args.vapiCallId
      ? await ctx.db
          .query("supportCalls")
          .withIndex("by_vapi_call_id", (q) =>
            q.eq("vapiCallId", args.vapiCallId),
          )
          .first()
      : null;

    if (existingCall && existingCall.conversationId === conversation._id) {
      await ctx.db.patch(existingCall._id, {
        queueEntryId,
        status:
          existingCall.status === "ended" || existingCall.status === "failed"
            ? existingCall.status
            : "in_progress",
        ...(args.controlUrl ? { controlUrl: args.controlUrl } : {}),
        ...(args.listenUrl ? { listenUrl: args.listenUrl } : {}),
      });
    } else if (args.vapiCallId) {
      await ctx.db.insert("supportCalls", {
        organizationId: args.organizationId,
        queueEntryId,
        conversationId: conversation._id,
        contactSessionId: contactSession._id,
        agentId: "AI Voice Assistant",
        vapiCallId: args.vapiCallId,
        status: "in_progress",
        startedAt: now,
        connectedAt: now,
        handoffState: "ai",
        assistantMuted: false,
        ...(args.controlUrl ? { controlUrl: args.controlUrl } : {}),
        ...(args.listenUrl ? { listenUrl: args.listenUrl } : {}),
      });
    }

    return { escalated: true, queueEntryId, position };
  },
});

export const patchCallControlState = internalMutation({
  args: {
    callId: v.id("supportCalls"),
    controlUrl: v.optional(v.string()),
    listenUrl: v.optional(v.string()),
    assistantMuted: v.optional(v.boolean()),
    handoffState: v.optional(
      v.union(v.literal("ai"), v.literal("human_takeover")),
    ),
    status: v.optional(
      v.union(
        v.literal("initiating"),
        v.literal("ringing"),
        v.literal("in_progress"),
        v.literal("ended"),
        v.literal("failed"),
      ),
    ),
    endedAt: v.optional(v.number()),
    durationSeconds: v.optional(v.number()),
    transcriptSummary: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const call = await ctx.db.get(args.callId);
    if (!call) return;

    const now = Date.now();
    const isTerminal = args.status === "ended" || args.status === "failed";
    const resolvedEndedAt = args.endedAt ?? now;
    await ctx.db.patch(args.callId, {
      ...(args.controlUrl ? { controlUrl: args.controlUrl } : {}),
      ...(args.listenUrl ? { listenUrl: args.listenUrl } : {}),
      ...(args.assistantMuted !== undefined
        ? { assistantMuted: args.assistantMuted }
        : {}),
      ...(args.handoffState ? { handoffState: args.handoffState } : {}),
      ...(args.status ? { status: args.status } : {}),
      ...(args.transcriptSummary
        ? { transcriptSummary: args.transcriptSummary }
        : {}),
      ...(isTerminal
        ? {
            endedAt: resolvedEndedAt,
            durationSeconds:
              args.durationSeconds ??
              call.durationSeconds ??
              Math.max(
                0,
                Math.round(
                  (resolvedEndedAt - (call.connectedAt ?? call.startedAt)) /
                    1000,
                ),
              ),
          }
        : {}),
    });
  },
});
