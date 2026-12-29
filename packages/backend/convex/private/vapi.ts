import { VapiClient, Vapi } from "@vapi-ai/server-sdk";
import { internal } from "../_generated/api";
import { action } from "../_generated/server";
import { getSecretValue, parseSecretString } from "../lib/secrets";
import { ConvexError, v } from "convex/values";
import {
  isConfiguredDemoActor,
  isE164PhoneNumber,
  MAX_PROMPT_LENGTH,
} from "../lib/requestSecurity";

export const getAssistants = action({
  args: {},
  handler: async (ctx): Promise<Vapi.Assistant[]> => {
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

    if (isConfiguredDemoActor(identity)) {
      return [
        {
          id: "demo-vapi-asst-1",
          orgId: orgId,
          name: "Aivon AI Voice Specialist (Demo)",
          model: {
            provider: "openai",
            model: "gpt-4o-mini",
            messages: [],
          },
          firstMessage:
            "👋 Hi! Thanks for calling Aivon AI Customer Support Demo. How can I assist you today?",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        } as unknown as Vapi.Assistant,
      ];
    }

    const plugin = await ctx.runQuery(
      internal.system.plugins.getByOrganizationIdAndService,
      {
        organizationId: orgId,
        service: "vapi",
      },
    );

    if (!plugin) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Plugin not found",
      });
    }

    const secretName = plugin.secretName;
    const secretValue = await getSecretValue(secretName);
    const secretData = parseSecretString<{
      privateApiKey: string;
      publicApiKey: string;
    }>(secretValue);

    if (!secretData) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Credentials not found",
      });
    }

    if (!secretData.privateApiKey || !secretData.publicApiKey) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Credentials incomplete. Please reconnect your Vapi account.",
      });
    }

    try {
      const vapiClient = new VapiClient({
        token: secretData.privateApiKey.trim(),
      });

      const assistants = await vapiClient.assistants.list();
      return assistants;
    } catch (err) {
      console.error("[Vapi Backend] Error listing assistants:", err);
      throw new ConvexError({
        code: "BAD_REQUEST",
        message:
          err instanceof Error
            ? err.message
            : "Failed to fetch assistants from Vapi. Please verify your Vapi Private API Key.",
      });
    }
  },
});

export const getPhoneNumbers = action({
  args: {},
  handler: async (ctx): Promise<Vapi.PhoneNumbersListResponseItem[]> => {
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

    if (isConfiguredDemoActor(identity)) {
      return [
        {
          id: "demo-phone-1",
          orgId: orgId,
          number: "+1 (800) 555-AIVON",
          name: "Aivon Demo Inbound Support Line",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        } as unknown as Vapi.PhoneNumbersListResponseItem,
      ];
    }

    const plugin = await ctx.runQuery(
      internal.system.plugins.getByOrganizationIdAndService,
      {
        organizationId: orgId,
        service: "vapi",
      },
    );

    if (!plugin) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Plugin not found",
      });
    }

    const secretName = plugin.secretName;
    const secretValue = await getSecretValue(secretName);
    const secretData = parseSecretString<{
      privateApiKey: string;
      publicApiKey: string;
    }>(secretValue);

    if (!secretData) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Credentials not found",
      });
    }

    if (!secretData.privateApiKey || !secretData.publicApiKey) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Credentials incomplete. Please reconnect your Vapi account.",
      });
    }

    try {
      const vapiClient = new VapiClient({
        token: secretData.privateApiKey.trim(),
      });

      const phoneNumbers = await vapiClient.phoneNumbers.list();
      return phoneNumbers;
    } catch (err) {
      console.error("[Vapi Backend] Error listing phone numbers:", err);
      throw new ConvexError({
        code: "BAD_REQUEST",
        message:
          err instanceof Error
            ? err.message
            : "Failed to fetch phone numbers from Vapi. Please verify your Vapi Private API Key.",
      });
    }
  },
});

function isAllowedVapiControlUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === "https:" &&
      (parsed.hostname === "vapi.ai" || parsed.hostname.endsWith(".vapi.ai"))
    );
  } catch {
    return false;
  }
}

export const controlLiveCall = action({
  args: {
    callId: v.id("supportCalls"),
    command: v.union(
      v.literal("mute_assistant"),
      v.literal("unmute_assistant"),
      v.literal("say"),
      v.literal("end_call"),
      v.literal("transfer"),
    ),
    content: v.optional(v.string()),
    destinationNumber: v.optional(v.string()),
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

    const callRecord = await ctx.runQuery(
      internal.system.vapiWebhook.getCallForControl,
      { callId: args.callId },
    );

    if (!callRecord || callRecord.organizationId !== orgId) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Call record not found",
      });
    }

    if (
      callRecord.status !== "initiating" &&
      callRecord.status !== "ringing" &&
      callRecord.status !== "in_progress"
    ) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "This call is no longer active",
      });
    }

    if (args.command === "say") {
      const text = args.content?.trim() ?? "";
      if (!text || text.length > MAX_PROMPT_LENGTH) {
        throw new ConvexError({
          code: "BAD_REQUEST",
          message: "Please provide a valid message to speak on the call",
        });
      }
    }

    if (args.command === "transfer") {
      const number = args.destinationNumber?.trim() ?? "";
      if (!isE164PhoneNumber(number)) {
        throw new ConvexError({
          code: "BAD_REQUEST",
          message: "Transfer number must be a valid E.164 phone number (e.g. +15551234567)",
        });
      }
    }

    let controlUrl = callRecord.controlUrl;
    let listenUrl = callRecord.listenUrl;

    const loadVapiClient = async () => {
      const plugin = await ctx.runQuery(
        internal.system.plugins.getByOrganizationIdAndService,
        { organizationId: orgId, service: "vapi" },
      );
      if (!plugin) return null;
      const secretValue = await getSecretValue(plugin.secretName);
      const secretData = parseSecretString<{
        privateApiKey: string;
        publicApiKey: string;
      }>(secretValue);
      if (!secretData?.privateApiKey) return null;
      return new VapiClient({ token: secretData.privateApiKey.trim() });
    };

    type VapiCallSnapshot = {
      status?: string;
      startedAt?: string;
      endedAt?: string;
      summary?: string;
      transcript?: string;
      endedReason?: string;
      analysis?: { summary?: string };
      monitor?: { controlUrl?: string; listenUrl?: string };
    };

    const syncEndedGracefully = async (
      msg: string,
      snapshot?: VapiCallSnapshot,
    ) => {
      const parsedEndedAt = snapshot?.endedAt
        ? Date.parse(snapshot.endedAt)
        : NaN;
      const parsedStartedAt = snapshot?.startedAt
        ? Date.parse(snapshot.startedAt)
        : NaN;
      const endedAt = Number.isFinite(parsedEndedAt) ? parsedEndedAt : undefined;
      const durationSeconds =
        Number.isFinite(parsedEndedAt) && Number.isFinite(parsedStartedAt)
          ? Math.max(0, Math.round((parsedEndedAt - parsedStartedAt) / 1000))
          : undefined;
      const rawSummary =
        snapshot?.analysis?.summary?.trim() ||
        snapshot?.summary?.trim() ||
        snapshot?.transcript?.trim().slice(0, 800) ||
        (snapshot?.endedReason
          ? `Call ended (${snapshot.endedReason}).`
          : undefined);

      await ctx.runMutation(internal.system.vapiWebhook.patchCallControlState, {
        callId: args.callId,
        status: "ended",
        assistantMuted: false,
        handoffState: "ai",
        ...(endedAt !== undefined ? { endedAt } : {}),
        ...(durationSeconds !== undefined ? { durationSeconds } : {}),
        ...(rawSummary ? { transcriptSummary: rawSummary } : {}),
      });

      return {
        ok: false as const,
        alreadyEnded: true as const,
        command: args.command,
        message: msg,
      };
    };

    if (!controlUrl && callRecord.vapiCallId) {
      const vapiClient = await loadVapiClient();
      if (!vapiClient) {
        throw new ConvexError({
          code: "NOT_FOUND",
          message: "Vapi plugin credentials are not configured",
        });
      }

      const vapiCall = (await vapiClient.calls.get(
        callRecord.vapiCallId,
      )) as VapiCallSnapshot;
      if (vapiCall.status === "ended") {
        return await syncEndedGracefully(
          "This voice call has already ended.",
          vapiCall,
        );
      }

      controlUrl = vapiCall.monitor?.controlUrl;
      listenUrl = vapiCall.monitor?.listenUrl;

      if (controlUrl) {
        await ctx.runMutation(internal.system.vapiWebhook.patchCallControlState, {
          callId: args.callId,
          controlUrl,
          ...(listenUrl ? { listenUrl } : {}),
        });
      }
    }

    if (!controlUrl || !isAllowedVapiControlUrl(controlUrl)) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "Live call control URL is not available for this call",
      });
    }

    const payload: Record<string, unknown> =
      args.command === "mute_assistant"
        ? { type: "control", control: "mute-assistant" }
        : args.command === "unmute_assistant"
          ? { type: "control", control: "unmute-assistant" }
          : args.command === "say"
            ? {
                type: "say",
                content: args.content!.trim(),
                endCallAfterSpoken: false,
              }
            : args.command === "transfer"
              ? {
                  type: "transfer",
                  destination: {
                    type: "number",
                    number: args.destinationNumber!.trim(),
                  },
                }
              : { type: "end-call" };

    const res = await fetch(controlUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      // Check whether the call already ended on Vapi's side so stale cards self-heal
      const errBody = await res.text().catch(() => "");
      let isEndedOnVapi =
        res.status === 404 ||
        res.status === 410 ||
        /ended|not found|inactive|closed/i.test(errBody);
      let snapshot: VapiCallSnapshot | undefined;

      if (callRecord.vapiCallId) {
        try {
          const vapiClient = await loadVapiClient();
          if (vapiClient) {
            snapshot = (await vapiClient.calls.get(
              callRecord.vapiCallId,
            )) as VapiCallSnapshot;
            if (snapshot.status === "ended") {
              isEndedOnVapi = true;
            }
          }
        } catch {
          // If the call can no longer be fetched from Vapi, treat it as ended
          if (res.status >= 500) {
            isEndedOnVapi = true;
          }
        }
      }

      if (isEndedOnVapi || args.command === "end_call") {
        return await syncEndedGracefully(
          "This voice call has already ended. Call card updated.",
          snapshot,
        );
      }

      throw new ConvexError({
        code: "BAD_REQUEST",
        message: `Vapi live call control failed (${res.status})`,
      });
    }

    if (args.command === "mute_assistant") {
      await ctx.runMutation(internal.system.vapiWebhook.patchCallControlState, {
        callId: args.callId,
        assistantMuted: true,
        handoffState: "human_takeover",
      });
    } else if (args.command === "unmute_assistant") {
      await ctx.runMutation(internal.system.vapiWebhook.patchCallControlState, {
        callId: args.callId,
        assistantMuted: false,
        handoffState: "ai",
      });
    } else if (args.command === "end_call") {
      await ctx.runMutation(internal.system.vapiWebhook.patchCallControlState, {
        callId: args.callId,
        status: "ended",
      });
    }

    return { ok: true, command: args.command };
  },
});

/**
 * Returns the authenticated operator's live audio listen URL (wss://) for an active Vapi call.
 * Fetched on-demand inside an authenticated action so raw monitor URLs are never broadcast
 * in broad conversation list queries.
 */
export const getLiveCallListenUrl = action({
  args: {
    callId: v.id("supportCalls"),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{ ok: true; listenUrl: string }> => {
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

    const callRecord: {
      organizationId: string;
      status: string;
      listenUrl?: string;
      vapiCallId?: string;
    } | null = await ctx.runQuery(
      internal.system.vapiWebhook.getCallForControl,
      { callId: args.callId },
    );

    if (!callRecord || callRecord.organizationId !== orgId) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Call record not found",
      });
    }

    if (
      callRecord.status !== "initiating" &&
      callRecord.status !== "ringing" &&
      callRecord.status !== "in_progress"
    ) {
      throw new ConvexError({
        code: "BAD_REQUEST",
        message: "This call is no longer active",
      });
    }

    let listenUrl = callRecord.listenUrl;

    if (!listenUrl && callRecord.vapiCallId) {
      const plugin = await ctx.runQuery(
        internal.system.plugins.getByOrganizationIdAndService,
        { organizationId: orgId, service: "vapi" },
      );
      if (plugin) {
        const secretValue = await getSecretValue(plugin.secretName);
        const secretData = parseSecretString<{
          privateApiKey: string;
          publicApiKey: string;
        }>(secretValue);
        if (secretData?.privateApiKey) {
          const vapiClient = new VapiClient({
            token: secretData.privateApiKey.trim(),
          });
          const vapiCall = (await vapiClient.calls.get(
            callRecord.vapiCallId,
          )) as {
            status?: string;
            monitor?: { controlUrl?: string; listenUrl?: string };
          };
          if (vapiCall.status === "ended") {
            throw new ConvexError({
              code: "BAD_REQUEST",
              message: "This voice call has already ended",
            });
          }
          listenUrl = vapiCall.monitor?.listenUrl;
          const controlUrl = vapiCall.monitor?.controlUrl;
          if (listenUrl || controlUrl) {
            await ctx.runMutation(
              internal.system.vapiWebhook.patchCallControlState,
              {
                callId: args.callId,
                ...(controlUrl ? { controlUrl } : {}),
                ...(listenUrl ? { listenUrl } : {}),
              },
            );
          }
        }
      }
    }

    if (!listenUrl) {
      throw new ConvexError({
        code: "NOT_FOUND",
        message: "Live audio listen stream is not available for this call",
      });
    }

    return {
      ok: true as const,
      listenUrl,
    };
  },
});
