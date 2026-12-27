import { ConvexError, v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { internal } from "../_generated/api";
import { isE164PhoneNumber, MAX_CALLBACK_SCHEDULE_MS } from "../lib/requestSecurity";

const AVG_CALL_DURATION_SECONDS = 180;

// ---------------------------------------------------------------------------
// Check organization agent availability & estimated wait before joining
// ---------------------------------------------------------------------------
export const getAvailability = query({
  args: {
    organizationId: v.string(),
    contactSessionId: v.id("contactSessions"),
  },
  handler: async (ctx, args) => {
    const contactSession = await ctx.db.get(args.contactSessionId);
    if (
      !contactSession ||
      contactSession.expiresAt < Date.now() ||
      contactSession.organizationId !== args.organizationId
    ) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Invalid session",
      });
    }

    const availableAgents = await ctx.db
      .query("supportAgentAvailability")
      .withIndex("by_organization_id_and_status", (q) =>
        q.eq("organizationId", args.organizationId).eq("status", "available"),
      )
      .collect();

    const waitingEntries = await ctx.db
      .query("supportQueue")
      .withIndex("by_organization_id_and_status", (q) =>
        q.eq("organizationId", args.organizationId).eq("status", "waiting"),
      )
      .collect();

    const activeAgentCount = availableAgents.length;
    const queueLength = waitingEntries.length;
    const estimatedWaitSeconds =
      queueLength === 0 && activeAgentCount > 0
        ? 0
        : Math.ceil(
            ((queueLength + 1) * AVG_CALL_DURATION_SECONDS) /
              Math.max(activeAgentCount, 1),
          );

    return {
      availableAgentsCount: activeAgentCount,
      waitingCustomersCount: queueLength,
      estimatedWaitSeconds,
      canConnectImmediately: activeAgentCount > 0 && queueLength === 0,
    };
  },
});

// ---------------------------------------------------------------------------
// Join the support queue
// ---------------------------------------------------------------------------
function normalizeQueuePhone(rawPhone?: string): string | undefined {
  if (!rawPhone) return undefined;
  const trimmed = rawPhone.trim();
  if (!trimmed) return undefined;
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return undefined;
  return hasPlus ? `+${digits}` : digits;
}

function isActiveQueueStatus(status: string): boolean {
  return (
    status === "waiting" ||
    status === "offered" ||
    status === "accepted" ||
    status === "connecting" ||
    status === "connected"
  );
}

// ---------------------------------------------------------------------------
// Customer: Check if session is expired or already has an active queue entry
// (deduplicated by conversationId, contactSessionId, or normalized phone)
// ---------------------------------------------------------------------------
export const getActiveEntry = query({
  args: {
    contactSessionId: v.id("contactSessions"),
    organizationId: v.string(),
  },
  handler: async (ctx, args) => {
    const contactSession = await ctx.db.get(args.contactSessionId);
    if (
      !contactSession ||
      contactSession.expiresAt < Date.now() ||
      contactSession.organizationId !== args.organizationId
    ) {
      return {
        sessionExpired: true,
        hasPhone: false,
        entry: null,
      };
    }

    const sessionEntries = await ctx.db
      .query("supportQueue")
      .withIndex("by_contact_session_id", (q) =>
        q.eq("contactSessionId", args.contactSessionId),
      )
      .order("desc")
      .collect();

    const activeBySession = sessionEntries.find(
      (e) =>
        e.organizationId === contactSession.organizationId &&
        isActiveQueueStatus(e.status),
    );
    if (activeBySession) {
      return {
        sessionExpired: false,
        hasPhone: Boolean(contactSession.phone),
        entry: activeBySession,
      };
    }

    const sessionPhone = normalizeQueuePhone(contactSession.phone);
    if (sessionPhone) {
      const activeStatuses: Array<
        "waiting" | "offered" | "accepted" | "connecting" | "connected"
      > = ["waiting", "offered", "accepted", "connecting", "connected"];

      const candidates = await Promise.all(
        activeStatuses.map((status) =>
          ctx.db
            .query("supportQueue")
            .withIndex("by_organization_id_and_status", (q) =>
              q
                .eq("organizationId", contactSession.organizationId)
                .eq("status", status),
            )
            .collect(),
        ),
      );

      const activeByPhone = candidates
        .flat()
        .find((e) => normalizeQueuePhone(e.customerPhone ?? e.callbackPhoneNumber) === sessionPhone);

      if (activeByPhone) {
        return {
          sessionExpired: false,
          hasPhone: true,
          entry: activeByPhone,
        };
      }
    }

    return {
      sessionExpired: false,
      hasPhone: Boolean(sessionPhone),
      entry: null,
    };
  },
});

export const join = mutation({
  args: {
    conversationId: v.id("conversations"),
    contactSessionId: v.id("contactSessions"),
  },
  handler: async (ctx, args) => {
    const contactSession = await ctx.db.get(args.contactSessionId);
    if (!contactSession || contactSession.expiresAt < Date.now()) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message:
          "Your 24-hour session has expired. Please enter your phone details again to continue.",
      });
    }

    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Conversation not found",
      });
    }
    if (
      conversation.contactSessionId !== contactSession._id ||
      conversation.organizationId !== contactSession.organizationId
    ) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Incorrect session",
      });
    }

    // 1. Reuse active entry for this conversation
    const existingByConversation = await ctx.db
      .query("supportQueue")
      .withIndex("by_conversation_id", (q) =>
        q.eq("conversationId", args.conversationId),
      )
      .collect();
    const activeConv = existingByConversation.find((e) =>
      isActiveQueueStatus(e.status),
    );
    if (activeConv) {
      return activeConv._id;
    }

    // 2. Reuse active entry for this contact session (prevents queue count inflation)
    const existingBySession = await ctx.db
      .query("supportQueue")
      .withIndex("by_contact_session_id", (q) =>
        q.eq("contactSessionId", args.contactSessionId),
      )
      .collect();
    const activeSession = existingBySession.find(
      (e) =>
        e.organizationId === conversation.organizationId &&
        isActiveQueueStatus(e.status),
    );
    if (activeSession) {
      return activeSession._id;
    }

    // 3. Reuse active entry matching the same phone number in this organization
    const sessionPhone = normalizeQueuePhone(contactSession.phone);
    if (sessionPhone) {
      const activeStatuses: Array<
        "waiting" | "offered" | "accepted" | "connecting" | "connected"
      > = ["waiting", "offered", "accepted", "connecting", "connected"];

      const candidates = await Promise.all(
        activeStatuses.map((status) =>
          ctx.db
            .query("supportQueue")
            .withIndex("by_organization_id_and_status", (q) =>
              q
                .eq("organizationId", conversation.organizationId)
                .eq("status", status),
            )
            .collect(),
        ),
      );

      const activeByPhone = candidates
        .flat()
        .find((e) => normalizeQueuePhone(e.customerPhone ?? e.callbackPhoneNumber) === sessionPhone);

      if (activeByPhone) {
        return activeByPhone._id;
      }
    }

    // Mark conversation escalated
    await ctx.db.patch(args.conversationId, {
      status: "escalated",
    });

    // Count existing waiting entries to assign position
    const waitingEntries = await ctx.db
      .query("supportQueue")
      .withIndex("by_organization_id_and_status", (q) =>
        q
          .eq("organizationId", conversation.organizationId)
          .eq("status", "waiting"),
      )
      .collect();

    const position = waitingEntries.length + 1;
    const estimatedWaitSeconds = position * AVG_CALL_DURATION_SECONDS;

    const queueEntryId = await ctx.db.insert("supportQueue", {
      organizationId: conversation.organizationId,
      conversationId: args.conversationId,
      contactSessionId: args.contactSessionId,
      customerName: contactSession.name,
      customerEmail: contactSession.email,
      ...(sessionPhone ? { customerPhone: sessionPhone } : {}),
      status: "waiting",
      priority: "normal",
      position,
      joinedAt: Date.now(),
      estimatedWaitSeconds,
      lastSeenAt: Date.now(),
      isCallback: false,
    });

    // Trigger AI summary generation
    await ctx.scheduler.runAfter(0, internal.system.queue.generateSummary, {
      queueEntryId,
      conversationId: args.conversationId,
    });

    // Trigger atomic matcher to see if an agent is immediately available
    await ctx.scheduler.runAfter(0, internal.system.queue.matchAndAssign, {
      organizationId: conversation.organizationId,
    });

    return queueEntryId;
  },
});

// ---------------------------------------------------------------------------
// Real-time query for customer's active queue state
// ---------------------------------------------------------------------------
export const getQueueStatus = query({
  args: {
    conversationId: v.id("conversations"),
    contactSessionId: v.id("contactSessions"),
  },
  handler: async (ctx, args) => {
    const contactSession = await ctx.db.get(args.contactSessionId);
    if (!contactSession || contactSession.expiresAt < Date.now()) {
      return null;
    }

    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation || conversation.contactSessionId !== contactSession._id)
      return null;

    const queueEntry = await ctx.db
      .query("supportQueue")
      .withIndex("by_conversation_id", (q) =>
        q.eq("conversationId", args.conversationId),
      )
      .filter((q) =>
        q.and(
          q.neq(q.field("status"), "cancelled"),
          q.neq(q.field("status"), "expired"),
        ),
      )
      .order("desc")
      .first();

    if (!queueEntry) {
      return null;
    }

    return {
      _id: queueEntry._id,
      status: queueEntry.status,
      position: queueEntry.position,
      estimatedWaitSeconds: queueEntry.estimatedWaitSeconds,
      assignedAgentName: queueEntry.assignedAgentName,
      isCallback: queueEntry.isCallback,
    };
  },
});

// ---------------------------------------------------------------------------
// Leave or cancel queue
// ---------------------------------------------------------------------------
export const leave = mutation({
  args: {
    queueEntryId: v.id("supportQueue"),
    contactSessionId: v.id("contactSessions"),
  },
  handler: async (ctx, args) => {
    const contactSession = await ctx.db.get(args.contactSessionId);
    const queueEntry = await ctx.db.get(args.queueEntryId);
    if (
      !contactSession ||
      contactSession.expiresAt < Date.now() ||
      !queueEntry ||
      queueEntry.contactSessionId !== contactSession._id
    ) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Invalid queue entry",
      });
    }

    await ctx.db.patch(args.queueEntryId, {
      status: "cancelled",
    });

    // If an agent was assigned, free up the agent
    if (queueEntry.assignedAgentId) {
      const agentRecord = await ctx.db
        .query("supportAgentAvailability")
          .withIndex("by_organization_id_and_agent_id", (q) =>
            q
              .eq("organizationId", queueEntry.organizationId)
              .eq("agentId", queueEntry.assignedAgentId!),
        )
          .unique();

      if (agentRecord) {
        await ctx.db.patch(agentRecord._id, {
          status: "available",
          currentConversationId: undefined,
          currentQueueEntryId: undefined,
        });
      }
    }

    // Recalculate remaining positions
    await ctx.scheduler.runAfter(
      0,
      internal.system.queue.recalculatePositions,
      {
        organizationId: queueEntry.organizationId,
      },
    );
  },
});

// ---------------------------------------------------------------------------
// Schedule a callback (ASAP or future time)
// ---------------------------------------------------------------------------
export const scheduleCallback = mutation({
  args: {
    conversationId: v.id("conversations"),
    contactSessionId: v.id("contactSessions"),
    scheduledFor: v.optional(v.number()),
    callbackPhoneNumber: v.string(),
  },
  handler: async (ctx, args) => {
    const contactSession = await ctx.db.get(args.contactSessionId);
    if (!contactSession || contactSession.expiresAt < Date.now()) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Invalid session",
      });
    }

    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Conversation not found",
      });
    }
    if (
      conversation.contactSessionId !== contactSession._id ||
      conversation.organizationId !== contactSession.organizationId
    ) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Incorrect session",
      });
    }

    const callbackPhoneNumber = args.callbackPhoneNumber.trim();
    if (!isE164PhoneNumber(callbackPhoneNumber)) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "A valid E.164 callback number is required",
      });
    }

    const scheduledFor = args.scheduledFor || Date.now();
    if (
      !Number.isFinite(scheduledFor) ||
      scheduledFor < Date.now() - 60_000 ||
      scheduledFor > Date.now() + MAX_CALLBACK_SCHEDULE_MS
    ) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "Callback time must be within the next 7 days",
      });
    }

    const queueEntryId = await ctx.db.insert("supportQueue", {
      organizationId: conversation.organizationId,
      conversationId: args.conversationId,
      contactSessionId: args.contactSessionId,
      customerName: contactSession.name,
      customerEmail: contactSession.email,
      status: "waiting",
      priority: "normal",
      position: 1,
      joinedAt: Date.now(),
      estimatedWaitSeconds: 0,
      lastSeenAt: Date.now(),
      isCallback: true,
      scheduledFor,
      callbackPhoneNumber,
    });

    await ctx.scheduler.runAfter(0, internal.system.queue.generateSummary, {
      queueEntryId,
      conversationId: args.conversationId,
    });

    return queueEntryId;
  },
});

// ---------------------------------------------------------------------------
// Heartbeat to keep waiting queue entry active
// ---------------------------------------------------------------------------
export const heartbeat = mutation({
  args: {
    queueEntryId: v.id("supportQueue"),
    contactSessionId: v.id("contactSessions"),
  },
  handler: async (ctx, args) => {
    const contactSession = await ctx.db.get(args.contactSessionId);
    const queueEntry = await ctx.db.get(args.queueEntryId);
    if (
      contactSession &&
      contactSession.expiresAt >= Date.now() &&
      queueEntry &&
      queueEntry.contactSessionId === contactSession._id
    ) {
      await ctx.db.patch(args.queueEntryId, {
        lastSeenAt: Date.now(),
      });
    }
  },
});

// ---------------------------------------------------------------------------
// Report call transition from client (connecting -> connected -> completed/failed)
// ---------------------------------------------------------------------------
export const updateCallStatus = mutation({
  args: {
    queueEntryId: v.id("supportQueue"),
    contactSessionId: v.id("contactSessions"),
    status: v.union(
      v.literal("connecting"),
      v.literal("connected"),
      v.literal("completed"),
      v.literal("failed"),
    ),
  },
  handler: async () => {
    // Queue/call state changes affect agent availability and must originate
    // from trusted server-side call processing, never an end-user browser.
    throw new ConvexError({
      code: "UNAUTHORIZED",
      message: "Call status is managed by the server",
    });
  },
});

// ---------------------------------------------------------------------------
// Customer: Register a real Vapi web call ID right after vapi.start()
// so the admin dashboard has immediate live call controls before webhooks arrive.
// ---------------------------------------------------------------------------
export const registerVoiceCall = mutation({
  args: {
    conversationId: v.id("conversations"),
    contactSessionId: v.id("contactSessions"),
    vapiCallId: v.string(),
  },
  handler: async (ctx, args) => {
    const contactSession = await ctx.db.get(args.contactSessionId);
    if (!contactSession || contactSession.expiresAt < Date.now()) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Invalid session",
      });
    }

    const conversation = await ctx.db.get(args.conversationId);
    if (
      !conversation ||
      conversation.contactSessionId !== contactSession._id ||
      conversation.organizationId !== contactSession.organizationId
    ) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Incorrect session",
      });
    }

    const trimmedCallId = args.vapiCallId.trim();
    if (!trimmedCallId || trimmedCallId.length > 128) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "Invalid voice call ID",
      });
    }

    const existing = await ctx.db
      .query("supportCalls")
      .withIndex("by_vapi_call_id", (q) => q.eq("vapiCallId", trimmedCallId))
      .first();

    if (existing) {
      if (existing.conversationId !== conversation._id) {
        throw new ConvexError({
          code: "UNAUTHORIZED",
          message: "Voice call belongs to another conversation",
        });
      }
      return existing._id;
    }

    const now = Date.now();
    return await ctx.db.insert("supportCalls", {
      organizationId: conversation.organizationId,
      conversationId: conversation._id,
      contactSessionId: contactSession._id,
      agentId: "AI Voice Assistant",
      vapiCallId: trimmedCallId,
      status: "in_progress",
      startedAt: now,
      connectedAt: now,
      handoffState: "ai",
      assistantMuted: false,
    });
  },
});

// ---------------------------------------------------------------------------
// Customer: Report when the widget's Vapi voice call disconnects/ends so the
// admin dashboard immediately transitions from Live to Call Ended + Summary
// even if the Vapi webhook is delayed or unreachable in local development.
// ---------------------------------------------------------------------------
export const completeVoiceCall = mutation({
  args: {
    conversationId: v.id("conversations"),
    contactSessionId: v.id("contactSessions"),
    vapiCallId: v.optional(v.string()),
    durationSeconds: v.optional(v.number()),
    transcriptMessages: v.optional(
      v.array(
        v.object({
          role: v.union(v.literal("user"), v.literal("assistant")),
          text: v.string(),
        }),
      ),
    ),
    endReason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const contactSession = await ctx.db.get(args.contactSessionId);
    if (!contactSession || contactSession.expiresAt < Date.now()) {
      return null;
    }

    const conversation = await ctx.db.get(args.conversationId);
    if (
      !conversation ||
      conversation.contactSessionId !== contactSession._id ||
      conversation.organizationId !== contactSession.organizationId
    ) {
      return null;
    }

    const trimmedCallId = args.vapiCallId?.trim();
    let targetCall = trimmedCallId
      ? await ctx.db
          .query("supportCalls")
          .withIndex("by_vapi_call_id", (q) => q.eq("vapiCallId", trimmedCallId))
          .first()
      : null;

    if (!targetCall || targetCall.conversationId !== conversation._id) {
      const convCalls = await ctx.db
        .query("supportCalls")
        .withIndex("by_conversation_id", (q) =>
          q.eq("conversationId", conversation._id),
        )
        .order("desc")
        .collect();
      targetCall =
        convCalls.find(
          (c) =>
            c.contactSessionId === contactSession._id &&
            Boolean(c.vapiCallId) &&
            (c.status === "in_progress" ||
              c.status === "ringing" ||
              c.status === "initiating"),
        ) ?? null;
    }

    if (!targetCall) {
      return null;
    }

    const now = Date.now();
    const startRef = targetCall.connectedAt ?? targetCall.startedAt;
    const computedDuration =
      args.durationSeconds !== undefined &&
      Number.isFinite(args.durationSeconds) &&
      args.durationSeconds >= 0
        ? Math.round(args.durationSeconds)
        : Math.max(0, Math.round((now - startRef) / 1000));

    const validTranscript = (args.transcriptMessages ?? [])
      .map((m) => ({ role: m.role, text: m.text.trim() }))
      .filter((m) => m.text.length > 0)
      .slice(-8);

    const formattedTranscript =
      validTranscript.length > 0
        ? validTranscript
            .map(
              (m) =>
                `${m.role === "assistant" ? "AI" : "Customer"}: ${m.text.slice(0, 140)}`,
            )
            .join(" | ")
            .slice(0, 800)
        : undefined;

    const reasonText = args.endReason?.trim();
    const fallbackSummary =
      reasonText === "customer-ended-call" || !reasonText
        ? "Call ended by customer."
        : `Call ended (${reasonText.slice(0, 80)}).`;

    const nextSummary =
      targetCall.transcriptSummary &&
      targetCall.transcriptSummary.length >= (formattedTranscript?.length ?? 0)
        ? targetCall.transcriptSummary
        : (formattedTranscript ?? targetCall.transcriptSummary ?? fallbackSummary);

    await ctx.db.patch(targetCall._id, {
      status: "ended",
      endedAt: targetCall.endedAt ?? now,
      durationSeconds:
        targetCall.status === "ended" && (targetCall.durationSeconds ?? 0) > 0
          ? targetCall.durationSeconds
          : computedDuration,
      assistantMuted: false,
      transcriptSummary: nextSummary,
    });

    return targetCall._id;
  },
});

// ---------------------------------------------------------------------------
// Customer: Fetch voice call logs for a specific conversation
// ---------------------------------------------------------------------------
export const getCallLogs = query({
  args: {
    conversationId: v.id("conversations"),
    contactSessionId: v.id("contactSessions"),
  },
  handler: async (ctx, args) => {
    const contactSession = await ctx.db.get(args.contactSessionId);
    if (!contactSession || contactSession.expiresAt < Date.now()) {
      return [];
    }

    const conversation = await ctx.db.get(args.conversationId);
    if (
      !conversation ||
      conversation.contactSessionId !== contactSession._id ||
      conversation.organizationId !== contactSession.organizationId
    ) {
      return [];
    }

    const calls = await ctx.db
      .query("supportCalls")
      .withIndex("by_conversation_id", (q) =>
        q.eq("conversationId", args.conversationId),
      )
      .order("desc")
      .collect();

    return calls.filter((c) => c.contactSessionId === args.contactSessionId);
  },
});
