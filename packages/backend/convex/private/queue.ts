import { ConvexError, v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { components, internal } from "../_generated/api";
import { saveMessage } from "@convex-dev/agent";
import { MAX_SKILL_COUNT, MAX_SKILL_LENGTH } from "../lib/requestSecurity";

// ---------------------------------------------------------------------------
// Operator: Real-time list of waiting & active queue entries
// ---------------------------------------------------------------------------
export const getQueueList = query({
  args: {
    status: v.optional(
      v.union(
        v.literal("waiting"),
        v.literal("accepted"),
        v.literal("connected"),
        v.literal("all")
      )
    ),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || !identity.orgId) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Organization not found",
      });
    }

    const orgId = identity.orgId as string;

    if (args.status && args.status !== "all") {
      return await ctx.db
        .query("supportQueue")
        .withIndex("by_organization_id_and_status", (q) =>
          q.eq("organizationId", orgId).eq("status", args.status as any)
        )
        .order("desc")
        .take(200);
    }

    // For "all" active items, leverage compound index by status to avoid scanning
    // thousands of historical completed/expired entries
    const activeStatuses: Array<"waiting" | "accepted" | "connecting" | "connected"> = [
      "waiting",
      "accepted",
      "connecting",
      "connected",
    ];

    const resultsByStatus = await Promise.all(
      activeStatuses.map((st) =>
        ctx.db
          .query("supportQueue")
          .withIndex("by_organization_id_and_status", (q) =>
            q.eq("organizationId", orgId).eq("status", st)
          )
          .order("desc")
          .take(100)
      )
    );

    const merged = resultsByStatus.flat();
    return merged.sort((a, b) => b.joinedAt - a.joinedAt);
  },
});

// ---------------------------------------------------------------------------
// Operator: Set agent presence (available | busy | offline)
// ---------------------------------------------------------------------------
export const setAgentPresence = mutation({
  args: {
    status: v.union(
      v.literal("available"),
      v.literal("busy"),
      v.literal("offline")
    ),
    skills: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || !identity.orgId) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Organization not found",
      });
    }

    const orgId = identity.orgId as string;
    if (
      args.skills &&
      (args.skills.length > MAX_SKILL_COUNT ||
        args.skills.some(
          (skill) => !skill.trim() || skill.trim().length > MAX_SKILL_LENGTH,
        ))
    ) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "Agent skills are invalid",
      });
    }

    const agentId = identity.subject;
    const agentName =
      identity.name ||
      `${identity.givenName ?? ""} ${identity.familyName ?? ""}`.trim() ||
      "Operator";
    const agentEmail = identity.email ?? "";

    const existing = await ctx.db
      .query("supportAgentAvailability")
      .withIndex("by_organization_id_and_agent_id", (q) =>
        q.eq("organizationId", orgId).eq("agentId", agentId),
      )
      .unique();

    if (existing) {
      await ctx.db.patch(existing._id, {
        status: args.status,
        agentName,
        agentEmail,
        skills: args.skills ?? existing.skills,
        lastActiveAt: Date.now(),
      });
    } else {
      await ctx.db.insert("supportAgentAvailability", {
        organizationId: orgId,
        agentId,
        agentName,
        agentEmail,
        status: args.status,
        skills: args.skills ?? [],
        lastActiveAt: Date.now(),
      });
    }

    // If marked available, trigger matcher for any waiting customers
    if (args.status === "available") {
      await ctx.scheduler.runAfter(0, internal.system.queue.matchAndAssign, {
        organizationId: orgId,
      });
    }
  },
});

// ---------------------------------------------------------------------------
// Operator: Get current agent presence & assigned call
// ---------------------------------------------------------------------------
export const getAgentPresence = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || !identity.orgId) {
      return null;
    }

    const agentId = identity.subject;

    return await ctx.db
      .query("supportAgentAvailability")
      .withIndex("by_organization_id_and_agent_id", (q) =>
        q.eq("organizationId", identity.orgId as string).eq("agentId", agentId),
      )
      .unique();
  },
});

// ---------------------------------------------------------------------------
// Operator: Manually accept / claim a waiting queue entry
// ---------------------------------------------------------------------------
export const acceptQueueEntry = mutation({
  args: {
    queueEntryId: v.id("supportQueue"),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || !identity.orgId) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Organization not found",
      });
    }

    const orgId = identity.orgId as string;
    const agentId = identity.subject;
    const agentName =
      identity.name ||
      `${identity.givenName ?? ""} ${identity.familyName ?? ""}`.trim() ||
      "Operator";

    const queueEntry = await ctx.db.get(args.queueEntryId);
    if (!queueEntry || queueEntry.organizationId !== orgId) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Queue entry not found",
      });
    }

    if (queueEntry.status !== "waiting") {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "Customer is no longer waiting",
      });
    }

    // Reserve customer
    await ctx.db.patch(args.queueEntryId, {
      status: "accepted",
      assignedAgentId: agentId,
      assignedAgentName: agentName,
      offeredAt: Date.now(),
    });

    // Update agent presence
    const agentRecord = await ctx.db
      .query("supportAgentAvailability")
      .withIndex("by_organization_id_and_agent_id", (q) =>
        q.eq("organizationId", orgId).eq("agentId", agentId),
      )
      .unique();

    if (agentRecord) {
      await ctx.db.patch(agentRecord._id, {
        status: "on_call",
        currentConversationId: queueEntry.conversationId,
        currentQueueEntryId: queueEntry._id,
        lastActiveAt: Date.now(),
      });
    }

    // Link an existing active Vapi call record if one exists for this queue entry.
    // Do NOT fabricate a fake supportCalls row for text-chat-only escalations.
    const existingCall = await ctx.db
      .query("supportCalls")
      .withIndex("by_queue_entry_id", (q) => q.eq("queueEntryId", args.queueEntryId))
      .first();

    if (!existingCall) {
      const convCalls = await ctx.db
        .query("supportCalls")
        .withIndex("by_conversation_id", (q) =>
          q.eq("conversationId", queueEntry.conversationId),
        )
        .order("desc")
        .collect();
      const activeVoiceCall = convCalls.find(
        (c) =>
          c.organizationId === orgId &&
          Boolean(c.vapiCallId) &&
          (c.status === "in_progress" ||
            c.status === "ringing" ||
            c.status === "initiating"),
      );
      if (activeVoiceCall) {
        await ctx.db.patch(activeVoiceCall._id, {
          queueEntryId: args.queueEntryId,
          agentId: agentName,
        });
      }
    }

    return queueEntry;
  },
});

// ---------------------------------------------------------------------------
// Operator: Attend / connect an accepted or waiting queue call
// ---------------------------------------------------------------------------
export const attendQueueEntry = mutation({
  args: {
    queueEntryId: v.id("supportQueue"),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || !identity.orgId) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Organization not found",
      });
    }

    const orgId = identity.orgId as string;
    const agentId = identity.subject;
    const agentName =
      identity.name ||
      `${identity.givenName ?? ""} ${identity.familyName ?? ""}`.trim() ||
      "Operator";

    const queueEntry = await ctx.db.get(args.queueEntryId);
    if (!queueEntry || queueEntry.organizationId !== orgId) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Queue entry not found",
      });
    }

    if (
      queueEntry.status === "completed" ||
      queueEntry.status === "cancelled" ||
      queueEntry.status === "expired" ||
      queueEntry.status === "failed"
    ) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "This queue call is no longer active",
      });
    }

    const now = Date.now();
    await ctx.db.patch(args.queueEntryId, {
      status: "connected",
      assignedAgentId: agentId,
      assignedAgentName: agentName,
      connectedAt: queueEntry.connectedAt ?? now,
    });

    const agentRecord = await ctx.db
      .query("supportAgentAvailability")
      .withIndex("by_organization_id_and_agent_id", (q) =>
        q.eq("organizationId", orgId).eq("agentId", agentId),
      )
      .unique();

    if (agentRecord) {
      await ctx.db.patch(agentRecord._id, {
        status: "on_call",
        currentConversationId: queueEntry.conversationId,
        currentQueueEntryId: queueEntry._id,
        lastActiveAt: now,
      });
    }

    const existingCall = await ctx.db
      .query("supportCalls")
      .withIndex("by_queue_entry_id", (q) => q.eq("queueEntryId", args.queueEntryId))
      .first();

    let liveCallId = existingCall?.vapiCallId ? existingCall._id : undefined;

    if (existingCall && existingCall.vapiCallId) {
      await ctx.db.patch(existingCall._id, {
        status:
          existingCall.status === "ended" || existingCall.status === "failed"
            ? existingCall.status
            : "in_progress",
        agentId: agentName,
        connectedAt: existingCall.connectedAt ?? now,
      });
    } else {
      // Check if an active Vapi voice call already exists for this conversation
      const convCalls = await ctx.db
        .query("supportCalls")
        .withIndex("by_conversation_id", (q) =>
          q.eq("conversationId", queueEntry.conversationId),
        )
        .order("desc")
        .collect();
      const activeVoiceCall = convCalls.find(
        (c) =>
          c.organizationId === orgId &&
          Boolean(c.vapiCallId) &&
          (c.status === "in_progress" ||
            c.status === "ringing" ||
            c.status === "initiating"),
      );

      if (activeVoiceCall) {
        await ctx.db.patch(activeVoiceCall._id, {
          queueEntryId: args.queueEntryId,
          status: "in_progress",
          agentId: agentName,
          connectedAt: activeVoiceCall.connectedAt ?? now,
        });
        liveCallId = activeVoiceCall._id;
      }
    }

    const finalCall = liveCallId ? await ctx.db.get(liveCallId) : null;
    const hasLiveVapiControl = Boolean(
      finalCall && (finalCall.controlUrl || finalCall.vapiCallId),
    );

    return {
      queueEntryId: queueEntry._id,
      conversationId: queueEntry.conversationId,
      liveCallId: hasLiveVapiControl ? liveCallId : undefined,
    };
  },
});

// ---------------------------------------------------------------------------
// Operator: Complete call and free up agent
// ---------------------------------------------------------------------------
export const completeQueueEntry = mutation({
  args: {
    queueEntryId: v.id("supportQueue"),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || !identity.orgId) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Organization not found",
      });
    }

    const orgId = identity.orgId as string;
    const queueEntry = await ctx.db.get(args.queueEntryId);
    if (!queueEntry || queueEntry.organizationId !== orgId) {
      throw new ConvexError({ code: "NOT_FOUND", message: "Queue entry not found" });
    }

    const now = Date.now();
    await ctx.db.patch(args.queueEntryId, {
      status: "completed",
      completedAt: now,
    });

    const existingCall = await ctx.db
      .query("supportCalls")
      .withIndex("by_queue_entry_id", (q) => q.eq("queueEntryId", args.queueEntryId))
      .first();

    if (existingCall && existingCall.status !== "ended" && existingCall.status !== "failed") {
      const startRef = existingCall.connectedAt ?? existingCall.startedAt;
      await ctx.db.patch(existingCall._id, {
        status: "ended",
        endedAt: now,
        durationSeconds: Math.max(0, Math.round((now - startRef) / 1000)),
      });
    }

    const targetAgentId = queueEntry.assignedAgentId || identity.subject;
    const agentRecord = await ctx.db
      .query("supportAgentAvailability")
      .withIndex("by_organization_id_and_agent_id", (q) =>
        q.eq("organizationId", orgId).eq("agentId", targetAgentId),
      )
      .unique();

    if (agentRecord) {
      await ctx.db.patch(agentRecord._id, {
        status: "available",
        currentConversationId: undefined,
        currentQueueEntryId: undefined,
        lastActiveAt: Date.now(),
      });
    }

    // Also free up completing operator if they were distinct and marked on_call for this queue entry
    if (identity.subject !== targetAgentId) {
      const operatorRecord = await ctx.db
        .query("supportAgentAvailability")
        .withIndex("by_organization_id_and_agent_id", (q) =>
          q.eq("organizationId", orgId).eq("agentId", identity.subject),
        )
        .unique();
      if (
        operatorRecord &&
        operatorRecord.currentQueueEntryId === args.queueEntryId
      ) {
        await ctx.db.patch(operatorRecord._id, {
          status: "available",
          currentConversationId: undefined,
          currentQueueEntryId: undefined,
          lastActiveAt: Date.now(),
        });
      }
    }

    // Match next customer
    await ctx.scheduler.runAfter(0, internal.system.queue.matchAndAssign, {
      organizationId: orgId,
    });
  },
});

// ---------------------------------------------------------------------------
// Operator: Invite the customer to join a voice call directly from chat
// ---------------------------------------------------------------------------
export const initiateCallFromChat = mutation({
  args: {
    conversationId: v.id("conversations"),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || !identity.orgId) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Organization not found",
      });
    }

    const orgId = identity.orgId as string;
    const agentId = identity.subject;
    const agentName =
      identity.name ||
      `${identity.givenName ?? ""} ${identity.familyName ?? ""}`.trim() ||
      "Support Specialist";

    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation || conversation.organizationId !== orgId) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Conversation not found",
      });
    }

    if (conversation.status === "resolved") {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "Cannot start a call on a resolved conversation",
      });
    }

    const contactSession = await ctx.db.get(conversation.contactSessionId);
    if (!contactSession) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Customer session not found",
      });
    }

    const now = Date.now();
    const existingEntries = await ctx.db
      .query("supportQueue")
      .withIndex("by_conversation_id", (q) =>
        q.eq("conversationId", args.conversationId),
      )
      .order("desc")
      .collect();

    const activeEntry = existingEntries.find(
      (e) =>
        e.organizationId === orgId &&
        (e.status === "waiting" ||
          e.status === "offered" ||
          e.status === "accepted" ||
          e.status === "connecting" ||
          e.status === "connected"),
    );

    let queueEntryId = activeEntry?._id;
    if (activeEntry) {
      await ctx.db.patch(activeEntry._id, {
        status: "accepted",
        assignedAgentId: agentId,
        assignedAgentName: agentName,
        offeredAt: now,
        lastSeenAt: now,
      });
    } else {
      queueEntryId = await ctx.db.insert("supportQueue", {
        organizationId: orgId,
        conversationId: args.conversationId,
        contactSessionId: contactSession._id,
        customerName: contactSession.name,
        customerEmail: contactSession.email,
        ...(contactSession.phone ? { customerPhone: contactSession.phone } : {}),
        status: "accepted",
        priority: "urgent",
        position: 1,
        joinedAt: now,
        offeredAt: now,
        estimatedWaitSeconds: 0,
        lastSeenAt: now,
        assignedAgentId: agentId,
        assignedAgentName: agentName,
        isCallback: false,
      });
    }

    const inviteMessage = `${agentName} is ready for a voice call. Tap "Connect Call" above when you're ready to join.`;
    await saveMessage(ctx, components.agent, {
      threadId: conversation.threadId,
      message: {
        role: "assistant",
        content: inviteMessage,
      },
    });

    await ctx.db.patch(args.conversationId, {
      status: "escalated",
      lastMessageText: inviteMessage,
      lastMessageRole: "assistant",
      lastMessageAt: now,
    });

    return {
      queueEntryId,
      agentName,
    };
  },
});

// ---------------------------------------------------------------------------
// Operator: Fetch voice call logs for a specific conversation
// ---------------------------------------------------------------------------
export const getCallLogs = query({
  args: {
    conversationId: v.id("conversations"),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || !identity.orgId) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Organization not found",
      });
    }

    const orgId = identity.orgId as string;

    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation || conversation.organizationId !== orgId) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Conversation not found",
      });
    }

    const calls = await ctx.db
      .query("supportCalls")
      .withIndex("by_conversation_id", (q) =>
        q.eq("conversationId", args.conversationId)
      )
      .order("desc")
      .collect();

    return calls
      .filter((c) => c.organizationId === orgId)
      .map(({ controlUrl, listenUrl, ...rest }) => ({
        ...rest,
        canControlLiveCall: Boolean(controlUrl || rest.vapiCallId),
      }));
  },
});
