import { Webhook } from "svix";
import { createClerkClient } from "@clerk/backend";
import type { WebhookEvent } from "@clerk/backend";
import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import {
  isAllowedSubscriptionStatus,
  isSafeOrganizationId,
  looksLikeConvexId,
  MAX_PROMPT_LENGTH,
  MAX_TRANSCRIPT_MESSAGES,
  timingSafeEqualString,
} from "./lib/requestSecurity";

const clerkClient = createClerkClient({
  secretKey: process.env.CLERK_SECRET_KEY || "",
});

const http = httpRouter();

http.route({
  path: "/clerk-webhook",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const contentLength = Number(request.headers.get("content-length") ?? "0");
    if (!Number.isFinite(contentLength) || contentLength > 1_000_000) {
      return new Response("Payload too large", { status: 413 });
    }

    const event = await validateRequest(request);

    if (!event) {
      return new Response("Error occurred", { status: 400 });
    }

    switch (event.type) {
      case "subscription.created":
      case "subscription.updated":
      case "subscription.active":
      case "subscription.pastDue": {
        const subscription = event.data as {
          status: string;
          payer?: {
            organization_id?: string;
          };
        };

        const organizationId = subscription.payer?.organization_id;

        if (!organizationId || !isSafeOrganizationId(organizationId)) {
          return new Response("Missing Organization ID", { status: 400 });
        }

        if (!isAllowedSubscriptionStatus(subscription.status)) {
          return new Response("Invalid subscription status", { status: 400 });
        }

        const newMaxAllowedMemberships =
          subscription.status === "active" ? 5 : 1;

        await clerkClient.organizations.updateOrganization(organizationId, {
          maxAllowedMemberships: newMaxAllowedMemberships,
        });

        await ctx.runMutation(internal.system.subscriptions.upsert, {
          organizationId,
          status: subscription.status,
        });

        break;
      }
      default:
        console.log("Ignored Clerk webhook event", event.type);
    }

    return new Response(null, { status: 200 });
  }),
});

http.route({
  path: "/vapi-webhook",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const contentLength = Number(request.headers.get("content-length") ?? "0");
    if (!Number.isFinite(contentLength) || contentLength > 1_000_000) {
      return new Response("Payload too large", { status: 413 });
    }

    // Voice events can modify conversations and query tenant RAG data; never
    // allow this endpoint to run without an independently configured secret.
    const expectedSecret = process.env.VAPI_WEBHOOK_SECRET;
    const headerSecret = request.headers.get("x-vapi-secret");
    if (!expectedSecret) {
      console.error("[VapiWebhook] VAPI_WEBHOOK_SECRET is not configured");
      return new Response("Webhook unavailable", { status: 503 });
    }
    if (
      !headerSecret ||
      !timingSafeEqualString(headerSecret, expectedSecret)
    ) {
      return new Response("Unauthorized", { status: 401 });
    }

    let payload: Record<string, unknown>;
    try {
      const rawPayload = await request.text();
      if (rawPayload.length > 1_000_000) {
        return new Response("Payload too large", { status: 413 });
      }
      payload = JSON.parse(rawPayload) as Record<string, unknown>;
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }

    const message = (payload.message ?? payload) as Record<string, unknown>;
    const msgType = message?.type as string | undefined;

    // 1. Tool / Function call handling during voice session
    if (msgType === "tool-calls") {
      const toolCalls = (message.toolCalls ?? []) as Array<{
        id: string;
        function?: {
          name: string;
          arguments: string | Record<string, unknown>;
        };
      }>;
      const callObj = (message.call ?? {}) as Record<string, unknown>;
      const varValues = (callObj.variableValues ?? {}) as Record<
        string,
        unknown
      >;
      const organizationId = varValues.organizationId as string | undefined;
      const conversationId = varValues.conversationId as string | undefined;

      const results = [];
      for (const call of toolCalls) {
        const fnName = call.function?.name;
        let fnArgs: Record<string, unknown> = {};
        try {
          fnArgs =
            typeof call.function?.arguments === "string"
              ? JSON.parse(call.function.arguments)
              : (call.function?.arguments ?? {});
        } catch {
          fnArgs = {};
        }

        let result = "";
        const query =
          typeof fnArgs.query === "string"
            ? fnArgs.query.slice(0, MAX_PROMPT_LENGTH)
            : "";
        if (
          (fnName === "search" || fnName === "searchKnowledgeBase") &&
          organizationId &&
          conversationId &&
          isSafeOrganizationId(organizationId) &&
          looksLikeConvexId(conversationId) &&
          query
        ) {
          result = await ctx.runAction(
            internal.system.vapiWebhook.executeVoiceSearch,
            {
              organizationId,
              query,
              conversationId,
            },
          );
        } else if (fnName === "escalateConversation") {
          const monitorObj = (callObj.monitor ?? {}) as Record<string, unknown>;
          const controlUrl =
            typeof monitorObj.controlUrl === "string"
              ? monitorObj.controlUrl
              : undefined;
          const listenUrl =
            typeof monitorObj.listenUrl === "string"
              ? monitorObj.listenUrl
              : undefined;
          const vapiCallId =
            typeof callObj.id === "string" ? callObj.id : undefined;
          const reason =
            typeof fnArgs.reason === "string"
              ? fnArgs.reason.slice(0, 500)
              : undefined;

          if (
            organizationId &&
            conversationId &&
            isSafeOrganizationId(organizationId) &&
            looksLikeConvexId(conversationId)
          ) {
            try {
              await ctx.runMutation(
                internal.system.vapiWebhook.escalateVoiceCall,
                {
                  organizationId,
                  conversationId: conversationId as Id<"conversations">,
                  vapiCallId,
                  controlUrl,
                  listenUrl,
                  reason,
                },
              );
              result =
                "The conversation has been escalated and added to the live human support queue. A human specialist has been alerted right now and can take over this call.";
            } catch (err) {
              console.error("[VapiWebhook] Error escalating voice call:", err);
              result =
                "I have flagged your request for a human specialist. Please stay on the line.";
            }
          } else {
            result =
              "The conversation has been escalated to human support specialists.";
          }
        } else if (fnName === "resolveConversation") {
          result = "The conversation has been marked as resolved.";
        } else {
          result = "Tool execution completed.";
        }

        results.push({
          toolCallId: call.id,
          result,
        });
      }

      return new Response(JSON.stringify({ results }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // 2. Live call status updates — mirror Vapi voice calls into supportCalls
    if (msgType === "status-update") {
      const callObj = (message.call ?? {}) as Record<string, unknown>;
      const varValues = (callObj.variableValues ?? {}) as Record<
        string,
        unknown
      >;
      const conversationId = varValues.conversationId as string | undefined;
      const organizationId = varValues.organizationId as string | undefined;
      const vapiCallId = callObj.id as string | undefined;
      const vapiStatus = message.status as string | undefined;
      const monitorObj = (callObj.monitor ?? {}) as Record<string, unknown>;
      const controlUrl =
        typeof monitorObj.controlUrl === "string"
          ? monitorObj.controlUrl
          : undefined;
      const listenUrl =
        typeof monitorObj.listenUrl === "string"
          ? monitorObj.listenUrl
          : undefined;

      if (
        conversationId &&
        organizationId &&
        vapiCallId &&
        isSafeOrganizationId(organizationId) &&
        looksLikeConvexId(conversationId)
      ) {
        const conversation = await ctx.runQuery(
          internal.system.conversations.getOne,
          {
            conversationId: conversationId as Id<"conversations">,
          },
        );
        if (!conversation || conversation.organizationId !== organizationId) {
          return new Response("Unauthorized", { status: 401 });
        }

        const mappedStatus =
          vapiStatus === "in-progress"
            ? ("in_progress" as const)
            : vapiStatus === "ringing"
              ? ("ringing" as const)
              : vapiStatus === "ended"
                ? ("ended" as const)
                : vapiStatus === "queued"
                  ? ("initiating" as const)
                  : null;

        if (mappedStatus) {
          try {
            await ctx.runMutation(
              internal.system.vapiWebhook.upsertVoiceCallStatus,
              {
                conversationId: conversationId as Id<"conversations">,
                vapiCallId,
                status: mappedStatus,
                durationSeconds: message.durationSeconds as number | undefined,
                ...(controlUrl ? { controlUrl } : {}),
                ...(listenUrl ? { listenUrl } : {}),
              },
            );
          } catch (err) {
            console.error("[VapiWebhook] Error updating call status:", err);
          }
        }
      }

      return new Response(JSON.stringify({ received: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // 3. End of call report — persist conversation transcript
    if (msgType === "end-of-call-report") {
      const callObj = (message.call ?? {}) as Record<string, unknown>;
      const varValues = (callObj.variableValues ?? {}) as Record<
        string,
        unknown
      >;
      const conversationId = varValues.conversationId as string | undefined;
      const organizationId = varValues.organizationId as string | undefined;
      const rawMessages = message.messages as
        Array<Record<string, unknown>> | undefined;

      if (
        conversationId &&
        organizationId &&
        Array.isArray(rawMessages) &&
        isSafeOrganizationId(organizationId) &&
        looksLikeConvexId(conversationId)
      ) {
        const conversation = await ctx.runQuery(
          internal.system.conversations.getOne,
          {
            conversationId: conversationId as Id<"conversations">,
          },
        );
        if (!conversation || conversation.organizationId !== organizationId) {
          return new Response("Unauthorized", { status: 401 });
        }
        const transcriptMessages = rawMessages
          .slice(0, MAX_TRANSCRIPT_MESSAGES)
          .map((m) => ({
            role:
              m.role === "bot" || m.role === "assistant"
                ? ("assistant" as const)
                : ("user" as const),
            text: String(m.message ?? m.content ?? "")
              .trim()
              .slice(0, MAX_PROMPT_LENGTH),
          }))
          .filter((m) => m.text.length > 0);

        try {
          await ctx.runMutation(
            internal.system.vapiWebhook.recordVoiceTranscript,
            {
              conversationId: conversationId as Id<"conversations">,
              transcriptMessages,
              vapiCallId: callObj.id as string | undefined,
              durationSeconds: message.durationSeconds as number | undefined,
            },
          );
        } catch (err) {
          console.error("[VapiWebhook] Error recording voice transcript:", err);
        }
      }

      return new Response(JSON.stringify({ received: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ status: "acknowledged" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }),
});

async function validateRequest(req: Request): Promise<WebhookEvent | null> {
  if (!process.env.CLERK_WEBHOOK_SECRET) {
    console.error("[ClerkWebhook] CLERK_WEBHOOK_SECRET is not configured");
    return null;
  }
  const payloadString = await req.text();
  if (payloadString.length > 1_000_000) {
    return null;
  }
  const svixHeaders = {
    "svix-id": req.headers.get("svix-id") || "",
    "svix-timestamp": req.headers.get("svix-timestamp") || "",
    "svix-signature": req.headers.get("svix-signature") || "",
  };

  const wh = new Webhook(process.env.CLERK_WEBHOOK_SECRET || "");

  try {
    return wh.verify(payloadString, svixHeaders) as unknown as WebhookEvent;
  } catch (error) {
    console.error(`Error verifying webhook event`, error);
    return null;
  }
}

export default http;
