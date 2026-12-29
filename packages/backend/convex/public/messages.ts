import { ConvexError, v } from "convex/values";
import { action, query } from "../_generated/server";
import { components, internal } from "../_generated/api";
import { supportAgent } from "../system/ai/agents/supportAgent";
import { paginationOptsValidator } from "convex/server";
import { saveMessage, vStreamArgs } from "@convex-dev/agent";
import { ModerationPipeline } from "../system/ai/security";
import { verifySignedSessionToken } from "../lib/sessionToken";
import {
  isConfiguredDemoOrganization,
  MAX_PROMPT_LENGTH,
  SESSION_MESSAGE_MAX_REQUESTS,
  SESSION_MESSAGE_WINDOW_MS,
} from "../lib/requestSecurity";

export const create = action({
  args: {
    prompt: v.string(),
    threadId: v.string(),
    contactSessionId: v.id("contactSessions"),
    sessionToken: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{
    deduplicated?: boolean;
    executionId?: string;
    status?: string;
    fallbackUsed?: boolean;
  } | void> => {
    // Cryptographically verify HMAC-SHA256 session token if provided
    if (args.sessionToken) {
      const tokenVerification = await verifySignedSessionToken(args.sessionToken);
      if (!tokenVerification.valid || !tokenVerification.payload) {
        throw new ConvexError({
          code: "UNAUTHORIZED",
          message:
            tokenVerification.reason ||
            "Cryptographic signature verification failed (tampered session token)",
        });
      }
      if (tokenVerification.payload.sessionId !== String(args.contactSessionId)) {
        throw new ConvexError({
          code: "UNAUTHORIZED",
          message: "Session token does not match contact session identity",
        });
      }
    }
    const contactSession = await ctx.runQuery(
      internal.system.contactSessions.getOne,
      {
        contactSessionId: args.contactSessionId,
      },
    );

    if (!contactSession || contactSession.expiresAt < Date.now()) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Invalid session",
      });
    }

    const conversation = await ctx.runQuery(
      internal.system.conversations.getByThreadId,
      {
        threadId: args.threadId,
      },
    );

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

    if (conversation.status === "resolved") {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "Conversation resolved",
      });
    }

    // Idempotency guard: prevent duplicate user messages or LLM calls when the
    // widget retries after a dropped response or reconnect.
    const cleanIdempotencyKey = args.idempotencyKey?.trim().slice(0, 128);
    if (cleanIdempotencyKey) {
      const existingExec = await ctx.runQuery(
        internal.system.orchestrations.getByIdempotencyKey,
        {
          idempotencyKey: cleanIdempotencyKey,
          organizationId: conversation.organizationId,
        },
      );
      if (
        existingExec &&
        (existingExec.status === "completed" ||
          existingExec.status === "escalated" ||
          existingExec.status === "running")
      ) {
        return {
          deduplicated: true,
          executionId: String(existingExec._id),
          status: existingExec.status,
        };
      }
    }

    const subscription = await ctx.runQuery(
      internal.system.subscriptions.getByOrganizationId,
      {
        organizationId: conversation.organizationId,
      },
    );

    const isSubscribed =
      subscription?.status === "active" ||
      isConfiguredDemoOrganization(conversation.organizationId);

    // Message limit to protect token usage is enforced only on the free tier. Paid subscriptions have unlimited messages.
    if (!isSubscribed) {
      const widgetSettings = await ctx.runQuery(
        internal.system.widgetSettings.getByOrganizationId,
        {
          organizationId: conversation.organizationId,
        },
      );

      const maxMessages =
        widgetSettings?.maxMessagesPerConversation &&
        widgetSettings.maxMessagesPerConversation > 0
          ? widgetSettings.maxMessagesPerConversation
          : 20;

      const existingMessages = await supportAgent.listMessages(ctx, {
        threadId: args.threadId,
        paginationOpts: { numItems: maxMessages + 1, cursor: null },
      });
      if (existingMessages.page.length >= maxMessages) {
        throw new ConvexError({
          code: "LIMIT_REACHED",
          message: `Conversation limit reached (${maxMessages}/${maxMessages} messages). Please upgrade your subscription or request a callback.`,
        });
      }
    }

    const sessionRateLimit = await ctx.runMutation(
      internal.system.rateLimits.checkKeyedWindow,
      {
        key: `session_messages:${args.contactSessionId}`,
        maxRequests: SESSION_MESSAGE_MAX_REQUESTS,
        windowMs: SESSION_MESSAGE_WINDOW_MS,
      },
    );
    if (!sessionRateLimit.allowed) {
      throw new ConvexError({
        code: "RATE_LIMITED",
        message:
          "You are sending messages too quickly. Please wait a few seconds before trying again.",
      });
    }

    if (args.prompt.length > MAX_PROMPT_LENGTH) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "Message exceeds the maximum allowed length",
      });
    }

    const isWaitingInQueue =
      conversation.status === "escalated" && isSubscribed
        ? await ctx.runQuery(internal.system.queue.isWaitingForHuman, {
            conversationId: conversation._id,
          })
        : false;

    const shouldTriggerAgent =
      (conversation.status === "unresolved" || isWaitingInQueue) &&
      isSubscribed;

    // Multi-stage input moderation: fail closed for critical content or when AI orchestration is inactive;
    // when AI orchestration is active, let it record a clean refusal response in the thread instead of failing silently.
    const moderation = ModerationPipeline.moderateInput(args.prompt);
    if (
      moderation.flagged &&
      (moderation.riskLevel === "critical" ||
        (!shouldTriggerAgent && moderation.riskLevel === "high"))
    ) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message:
          "Your message violates safety guidelines and cannot be processed.",
      });
    }

    // Tenant-level distributed rate limit admission (Free / Pro / Enterprise)
    const tenantAdmission = await ctx.runMutation(
      internal.system.rateLimits.checkAndAdmit,
      {
        organizationId: conversation.organizationId,
        estimatedTokens: 600,
      },
    );
    if (!tenantAdmission.allowed) {
      const quotaExceeded =
        "reason" in tenantAdmission &&
        tenantAdmission.reason === "QUOTA_EXHAUSTED";
      throw new ConvexError({
        code: quotaExceeded ? "QUOTA_EXHAUSTED" : "RATE_LIMITED",
        message: quotaExceeded
          ? "Monthly AI token quota exceeded for your organization's subscription plan. Please upgrade to continue."
          : "Organization rate limit reached. Please wait a moment before sending more messages.",
      });
    }

    try {
      // Refresh contact session asynchronously so message creation TTFB is immediate
      await ctx.scheduler.runAfter(0, internal.system.contactSessions.refresh, {
        contactSessionId: args.contactSessionId,
      });

      const cleanPrompt = moderation.sanitizedText;

      // Fetch active long-term memories for this customer
      const customerIdentifier =
        contactSession.email || String(args.contactSessionId);

      const savedUserMessage = await saveMessage(ctx, components.agent, {
        threadId: args.threadId,
        message: {
          role: "user",
          content: cleanPrompt,
        },
      });

      await ctx.runMutation(internal.system.conversations.updateLastMessage, {
        conversationId: conversation._id,
        lastMessageText: cleanPrompt,
        lastMessageRole: "user",
        lastMessageAt: Date.now(),
      });

      if (shouldTriggerAgent) {
        await ctx.scheduler.runAfter(0, internal.system.messages.processAgentTurn, {
          organizationId: conversation.organizationId,
          conversationId: conversation._id,
          threadId: args.threadId,
          contactSessionId: args.contactSessionId,
          customerIdentifier,
          prompt: cleanPrompt,
          promptMessageId: savedUserMessage.messageId,
          ...(cleanIdempotencyKey
            ? { idempotencyKey: cleanIdempotencyKey }
            : {}),
          estimatedTokensReserved: 600,
        });

        // Token reservation is reconciled inside `system.messages.processAgentTurn`.
        return {
          deduplicated: false,
          status: "queued",
        };
      }

      // No AI turn scheduled: release reservation immediately
      await ctx.runMutation(internal.system.rateLimits.reconcileTokens, {
        organizationId: conversation.organizationId,
        estimatedTokensReserved: 600,
        actualTokensUsed: 0,
      });
      return {
        deduplicated: false,
        status: "saved",
      };
    } catch (err) {
      await ctx.runMutation(internal.system.rateLimits.reconcileTokens, {
        organizationId: conversation.organizationId,
        estimatedTokensReserved: 600,
        actualTokensUsed: 0,
      });
      throw err;
    }
  },
});

export const getMany = query({
  args: {
    threadId: v.string(),
    paginationOpts: paginationOptsValidator,
    contactSessionId: v.id("contactSessions"),
    streamArgs: vStreamArgs,
  },
  handler: async (ctx, args) => {
    const contactSession = await ctx.db.get(args.contactSessionId);

    if (!contactSession || contactSession.expiresAt < Date.now()) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Invalid session",
      });
    }

    const conversation = await ctx.db
      .query("conversations")
      .withIndex("by_thread_id", (q) => q.eq("threadId", args.threadId))
      .unique();
    if (!conversation || conversation.contactSessionId !== contactSession._id) {
      throw new ConvexError({
        code: "UNAUTHORIZED",
        message: "Incorrect session",
      });
    }

    try {
      const paginated = await supportAgent.listMessages(ctx, {
        threadId: args.threadId,
        paginationOpts: args.paginationOpts,
      });

      const streams = await supportAgent.syncStreams(ctx, {
        threadId: args.threadId,
        streamArgs: args.streamArgs,
      });

      return {
        ...paginated,
        streams,
      };
    } catch {
      return {
        page: [],
        isDone: true,
        continueCursor: "",
        streams: undefined,
      };
    }
  },
});
