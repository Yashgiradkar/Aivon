"use client";

import { useState } from "react";
import { useAction, useQuery } from "convex/react";
import { api } from "@workspace/backend/_generated/api";
import { Id } from "@workspace/backend/_generated/dataModel";
import { Button } from "@workspace/ui/components/button";
import { Input } from "@workspace/ui/components/input";
import { toast } from "sonner";
import {
  PhoneCallIcon,
  ClockIcon,
  PhoneOffIcon,
  FileTextIcon,
  RadioIcon,
  MicOffIcon,
  MicIcon,
  SendIcon,
  PhoneForwardedIcon,
  InfoIcon,
  MessageSquareTextIcon,
  BotIcon,
  UserIcon,
  AlertCircleIcon,
} from "lucide-react";
import { format } from "date-fns";

interface ConversationCallLogsProps {
  conversationId: Id<"conversations">;
}

function parseSummaryLines(summary: string): Array<{ speaker: "AI" | "Customer" | null; text: string }> {
  const parts = summary
    .split(" | ")
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length <= 1 && !summary.startsWith("AI:") && !summary.startsWith("Customer:")) {
    return [{ speaker: null, text: summary }];
  }

  return parts.map((part) => {
    if (part.startsWith("AI:")) {
      return { speaker: "AI", text: part.slice(3).trim() };
    }
    if (part.startsWith("Customer:")) {
      return { speaker: "Customer", text: part.slice(9).trim() };
    }
    return { speaker: null, text: part };
  });
}

export const ConversationCallLogs = ({ conversationId }: ConversationCallLogsProps) => {
  const callLogs = useQuery(api.private.queue.getCallLogs, { conversationId });
  const controlLiveCall = useAction(api.private.vapi.controlLiveCall);
  const getLiveCallListenUrl = useAction(api.private.vapi.getLiveCallListenUrl);

  const [pendingCallId, setPendingCallId] = useState<string | null>(null);
  const [sayTextByCall, setSayTextByCall] = useState<Record<string, string>>({});
  const [transferByCall, setTransferByCall] = useState<Record<string, string>>({});
  const [listenUrlByCall, setListenUrlByCall] = useState<Record<string, string>>({});

  if (!callLogs || callLogs.length === 0) {
    return null;
  }

  const formatDuration = (seconds?: number) => {
    if (seconds === undefined || seconds <= 0) return "0s";
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    if (mins === 0) return `${secs}s`;
    return `${mins}m ${secs}s`;
  };

  const runControl = async (
    callId: Id<"supportCalls">,
    command: "mute_assistant" | "unmute_assistant" | "say" | "end_call" | "transfer",
    extra?: { content?: string; destinationNumber?: string },
  ) => {
    setPendingCallId(callId);
    try {
      const result = await controlLiveCall({
        callId,
        command,
        ...extra,
      });
      if ("alreadyEnded" in result && result.alreadyEnded) {
        toast.info(result.message ?? "This voice call has already ended.");
        return;
      }
      if (command === "mute_assistant") {
        toast.success("AI assistant muted — control mode active");
      } else if (command === "unmute_assistant") {
        toast.success("AI assistant resumed");
      } else if (command === "say") {
        setSayTextByCall((prev) => ({ ...prev, [callId]: "" }));
        toast.success("Message spoken on active call");
      } else if (command === "transfer") {
        setTransferByCall((prev) => ({ ...prev, [callId]: "" }));
        toast.success("Call transfer initiated");
      } else if (command === "end_call") {
        toast.success("Call ended");
      }
    } catch (err) {
      const msg =
        (err as { data?: { message?: string }; message?: string })?.data?.message ||
        (err instanceof Error ? err.message : "Failed to control live call");
      toast.error(msg);
    } finally {
      setPendingCallId(null);
    }
  };

  return (
    <div className="my-3 space-y-3 px-4">
      {callLogs.map((call) => {
        const isActive =
          call.status === "in_progress" ||
          call.status === "ringing" ||
          call.status === "initiating";
        const isEnded = call.status === "ended";
        const isFailed = call.status === "failed";
        const isLiveVapi = isActive && call.canControlLiveCall;
        const isChatOnly = isActive && !call.canControlLiveCall;
        const isAiMuted = Boolean(call.assistantMuted || call.handoffState === "human_takeover");
        const isBusy = pendingCallId === call._id;
        const sayText = sayTextByCall[call._id] ?? "";
        const transferNumber = transferByCall[call._id] ?? "";

        const summaryLines = call.transcriptSummary
          ? parseSummaryLines(call.transcriptSummary)
          : [];

        const cardBorderClass = isLiveVapi
          ? isAiMuted
            ? "border-border bg-white shadow-sm"
            : "border-emerald-500/35 bg-white shadow-sm"
          : isFailed
            ? "border-rose-500/30 bg-white"
            : "border-border bg-white";

        const iconWrapClass = isLiveVapi
          ? isAiMuted
            ? "bg-neutral-100 text-neutral-700"
            : "bg-emerald-500/10 text-emerald-600"
          : isEnded
            ? "bg-neutral-100 text-neutral-500"
            : isFailed
              ? "bg-rose-500/10 text-rose-600"
              : "bg-amber-500/10 text-amber-600";

        return (
          <div
            key={call._id}
            className={`overflow-hidden rounded-xl border transition-all ${cardBorderClass}`}
          >
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-white px-4 py-3">
              <div className="flex items-center gap-2.5">
                <div className={`flex size-8 items-center justify-center rounded-lg ${iconWrapClass}`}>
                  {isEnded ? (
                    <PhoneOffIcon className="size-4" />
                  ) : isFailed ? (
                    <AlertCircleIcon className="size-4" />
                  ) : isChatOnly ? (
                    <MessageSquareTextIcon className="size-4" />
                  ) : (
                    <PhoneCallIcon className="size-4" />
                  )}
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="text-sm font-semibold text-foreground">
                      {isEnded
                        ? "Voice Call Ended"
                        : isFailed
                          ? "Voice Call Failed"
                          : isChatOnly
                            ? "Text Chat Escalation"
                            : "Live Voice Support Call"}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {format(call.startedAt, "MMM d, h:mm a")}
                    </span>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {isLiveVapi
                      ? isAiMuted
                        ? "AI paused • Operator microphone is NOT connected"
                        : "AI voice assistant is speaking with the customer"
                      : isEnded
                        ? `Disconnected${call.endedAt ? ` at ${format(call.endedAt, "h:mm a")}` : ""}`
                        : isFailed
                          ? "Call did not complete"
                          : "No active Vapi voice stream attached"}
                  </p>
                </div>
              </div>

              {/* Status pill */}
              {isLiveVapi ? (
                isAiMuted ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-neutral-300 bg-neutral-100 px-2.5 py-1 text-xs font-medium text-neutral-700">
                    <MicOffIcon className="size-3" />
                    AI Muted · Control Mode
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                    <RadioIcon className="size-3 animate-pulse" />
                    AI Handling Call
                  </span>
                )
              ) : isChatOnly ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-700 dark:text-amber-300">
                  <MessageSquareTextIcon className="size-3" />
                  Chat Only
                </span>
              ) : isEnded ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
                  <PhoneOffIcon className="size-3" />
                  Call Ended
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-xs font-medium text-rose-700 dark:text-rose-300">
                  <AlertCircleIcon className="size-3" />
                  {isFailed ? "Failed" : call.status}
                </span>
              )}
            </div>

            {/* Metadata bar */}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 px-4 py-2.5 text-xs text-muted-foreground">
              {call.agentId && (
                <div className="flex items-center gap-1.5">
                  <UserIcon className="size-3.5 text-muted-foreground/80" />
                  <span>
                    Handled by:{" "}
                    <strong className="font-medium text-foreground">{call.agentId}</strong>
                  </span>
                </div>
              )}
              {call.durationSeconds !== undefined && call.durationSeconds > 0 && (
                <div className="flex items-center gap-1.5">
                  <ClockIcon className="size-3.5 text-muted-foreground/80" />
                  <span>
                    Duration:{" "}
                    <strong className="font-medium text-foreground">
                      {formatDuration(call.durationSeconds)}
                    </strong>
                  </span>
                </div>
              )}
              {call.vapiCallId && (
                <div className="ml-auto hidden font-mono text-[10px] text-muted-foreground/70 sm:block">
                  ID: {call.vapiCallId.slice(0, 12)}…
                </div>
              )}
            </div>

            {/* Active Vapi Live Control Panel */}
            {isLiveVapi && (
              <div className="space-y-3 border-t border-border/60 bg-white px-4 py-3">
                {/* Explicit connection clarity notice */}
                <div
                  className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                    isAiMuted
                      ? "border-neutral-200 bg-neutral-50 text-neutral-700"
                      : "border-emerald-500/25 bg-emerald-500/5 text-emerald-900 dark:text-emerald-200"
                  }`}
                >
                  <InfoIcon className="mt-0.5 size-3.5 shrink-0" />
                  <p className="leading-relaxed">
                    {isAiMuted ? (
                      <>
                        <strong>You are NOT connected via browser mic.</strong> The AI
                        assistant is paused. Send a spoken text message below or transfer
                        this live call to your phone / SIP line to speak directly.
                      </>
                    ) : (
                      <>
                        <strong>Monitoring mode.</strong> The AI assistant is currently
                        talking to the customer. Mute the AI to send spoken messages or
                        transfer to your phone.
                      </>
                    )}
                  </p>
                </div>

                {/* Primary Controls */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={isAiMuted ? "default" : "outline"}
                    className="h-8 gap-1.5 text-xs"
                    disabled={isBusy}
                    onClick={() =>
                      runControl(
                        call._id,
                        isAiMuted ? "unmute_assistant" : "mute_assistant",
                      )
                    }
                  >
                    {isAiMuted ? (
                      <>
                        <MicIcon className="size-3.5" />
                        Resume AI Assistant
                      </>
                    ) : (
                      <>
                        <MicOffIcon className="size-3.5" />
                        Mute AI (Take Control)
                      </>
                    )}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 gap-1.5 text-xs"
                    disabled={isBusy}
                    onClick={async () => {
                      setPendingCallId(call._id);
                      try {
                        const res = await getLiveCallListenUrl({ callId: call._id });
                        if (res.listenUrl) {
                          setListenUrlByCall((prev) => ({
                            ...prev,
                            [call._id]: res.listenUrl,
                          }));
                          await navigator.clipboard?.writeText(res.listenUrl).catch(() => {});
                          toast.success("Live listen URL ready (copied to clipboard)");
                        }
                      } catch (err) {
                        const msg =
                          (err as { data?: { message?: string }; message?: string })?.data?.message ||
                          (err instanceof Error ? err.message : "Unable to fetch live listen stream");
                        toast.error(msg);
                      } finally {
                        setPendingCallId(null);
                      }
                    }}
                  >
                    <RadioIcon className="size-3.5" />
                    {listenUrlByCall[call._id] ? "Refresh Listen URL" : "Listen Live"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    className="h-8 gap-1.5 text-xs"
                    disabled={isBusy}
                    onClick={() => runControl(call._id, "end_call")}
                  >
                    <PhoneOffIcon className="size-3.5" />
                    End Call
                  </Button>
                </div>

                {/* Secondary Actions: Speak + Transfer stacked cleanly */}
                <div className="grid gap-2.5 pt-1 sm:grid-cols-2">
                  <div className="space-y-1 rounded-lg border border-border/70 bg-background p-2.5">
                    <label className="block text-[11px] font-medium text-foreground">
                      Speak a message (Text-to-Speech)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <Input
                        className="h-8 text-xs"
                        placeholder="Type message for the caller to hear..."
                        value={sayText}
                        disabled={isBusy}
                        onChange={(e) =>
                          setSayTextByCall((prev) => ({
                            ...prev,
                            [call._id]: e.target.value,
                          }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && sayText.trim()) {
                            e.preventDefault();
                            void runControl(call._id, "say", { content: sayText });
                          }
                        }}
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="h-8 shrink-0 gap-1 text-xs"
                        disabled={isBusy || !sayText.trim()}
                        onClick={() => runControl(call._id, "say", { content: sayText })}
                      >
                        <SendIcon className="size-3" />
                        Speak
                      </Button>
                    </div>
                  </div>

                  <div className="space-y-1 rounded-lg border border-border/70 bg-background p-2.5">
                    <label className="block text-[11px] font-medium text-foreground">
                      Transfer call to phone (E.164)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <Input
                        className="h-8 text-xs"
                        placeholder="+15551234567"
                        value={transferNumber}
                        disabled={isBusy}
                        onChange={(e) =>
                          setTransferByCall((prev) => ({
                            ...prev,
                            [call._id]: e.target.value,
                          }))
                        }
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 shrink-0 gap-1 text-xs"
                        disabled={isBusy || !transferNumber.trim()}
                        onClick={() =>
                          runControl(call._id, "transfer", {
                            destinationNumber: transferNumber,
                          })
                        }
                      >
                        <PhoneForwardedIcon className="size-3" />
                        Transfer
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Chat-Only Escalation Notice */}
            {isChatOnly && (
              <div className="border-t border-amber-500/20 bg-amber-500/5 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-300">
                This escalation started in text chat — there is no live voice call connected.
                Reply directly in the chat box below.
              </div>
            )}

            {/* Call Log Summary (always shown for ended/failed calls, or when present) */}
            {(isEnded || isFailed || summaryLines.length > 0) && (
              <div className="border-t border-border/60 bg-neutral-50/70 px-4 py-3 text-xs">
                <div className="mb-2 flex items-center gap-1.5 font-semibold text-foreground">
                  <FileTextIcon className="size-3.5 text-primary" />
                  <span>Call Log Summary</span>
                </div>
                {summaryLines.length > 0 ? (
                  <div className="space-y-1.5">
                    {summaryLines.map((line, idx) =>
                      line.speaker ? (
                        <div
                          key={idx}
                          className="flex items-start gap-2 rounded-md border border-border/50 bg-background px-2.5 py-1.5"
                        >
                          {line.speaker === "AI" ? (
                            <BotIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
                          ) : (
                            <UserIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                          )}
                          <div className="min-w-0 leading-relaxed">
                            <span className="mr-1.5 font-medium text-foreground">
                              {line.speaker}:
                            </span>
                            <span className="text-muted-foreground">{line.text}</span>
                          </div>
                        </div>
                      ) : (
                        <p key={idx} className="leading-relaxed text-muted-foreground">
                          {line.text}
                        </p>
                      ),
                    )}
                  </div>
                ) : (
                  <p className="text-muted-foreground">
                    No transcript was recorded for this call.
                  </p>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
