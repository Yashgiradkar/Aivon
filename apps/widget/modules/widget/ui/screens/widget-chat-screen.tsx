"use client";

import { AISuggestion, AISuggestions } from "@workspace/ui/components/ai/suggestion";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useForm } from "react-hook-form";
import { useThreadMessages, toUIMessages } from "@convex-dev/agent/react";
import { WidgetHeader } from "@/modules/widget/ui/components/widget-header";
import { Button } from "@workspace/ui/components/button";
import { useAtomValue, useSetAtom } from "jotai";
import { ArrowLeftIcon, MenuIcon, PhoneCallIcon } from "lucide-react";
import { DictationButton } from "@workspace/ui/components/dictation-button";
import { DicebearAvatar } from "@workspace/ui/components/dicebear-avatar";
import { cn, formatDisplayMessageContent } from "@workspace/ui/lib/utils";
import { useInfiniteScroll } from "@workspace/ui/hooks/use-infinite-scroll";
import { InfiniteScrollTrigger } from "@workspace/ui/components/infinite-scroll-trigger";
import { contactSessionIdAtomFamily, contactSessionTokenAtomFamily, conversationIdAtom, hasVapiSecretsAtom, organizationIdAtom, screenAtom, widgetSettingsAtom } from "../../atoms/widget-atoms";
import { useAction, useQuery } from "convex/react";
import { api } from "@workspace/backend/_generated/api";
import { Form, FormField } from "@workspace/ui/components/form";
import {
  AIConversation,
  AIConversationContent,
  AIConversationScrollButton,
} from "@workspace/ui/components/ai/conversation";
import {
  AIInput,
  AIInputSubmit,
  AIInputTextarea,
  AIInputToolbar,
  AIInputTools,
} from "@workspace/ui/components/ai/input";
import { AIMessage, AIMessageContent } from "@workspace/ui/components/ai/message";
import { AIResponse } from "@workspace/ui/components/ai/response";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WidgetQueueBanner } from "../components/widget-queue-banner";
import { WidgetCallbackDialog } from "../components/widget-callback-dialog";
import { WidgetCallLogs } from "../components/widget-call-logs";
import {
  HeadsetIcon,
  PhoneForwardedIcon,
  MessageSquareIcon,
  AlertCircleIcon,
  WifiOffIcon,
  RotateCwIcon,
  ClockIcon,
  CheckIcon,
  XIcon,
} from "lucide-react";
import { useMutation } from "convex/react";
import {
  computeBackoffDelayMs,
  createIdempotencyKey,
  isRetryableDeliveryError,
  loadDraft,
  loadOutbox,
  MAX_DELIVERY_RETRIES,
  OutboxMessage,
  saveDraft,
  saveOutbox,
} from "../../lib/message-delivery";

const formSchema = z.object({
  message: z.string().min(1, "Message is required"),
});

export const WidgetChatScreen = () => {
  const setScreen = useSetAtom(screenAtom);
  const setConversationId = useSetAtom(conversationIdAtom);

  const [callbackOpen, setCallbackOpen] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(
    typeof navigator === "undefined" ? true : navigator.onLine
  );
  const [outbox, setOutbox] = useState<OutboxMessage[]>([]);
  const retryTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const widgetSettings = useAtomValue(widgetSettingsAtom);
  const conversationId = useAtomValue(conversationIdAtom);
  const organizationId = useAtomValue(organizationIdAtom);
  const hasVapiSecrets = useAtomValue(hasVapiSecretsAtom);
  const contactSessionId = useAtomValue(
    contactSessionIdAtomFamily(organizationId || "")
  );
  const contactSessionToken = useAtomValue(
    contactSessionTokenAtomFamily(organizationId || "")
  );

  const maxMessages = widgetSettings?.maxMessagesPerConversation ?? 20;

  const joinQueue = useMutation(api.public.queue.join);

  const handleRequestHuman = async () => {
    if (!conversationId || !contactSessionId) return;
    try {
      await joinQueue({
        conversationId,
        contactSessionId,
      });
    } catch (err) {
      console.error("Failed to join queue:", err);
    }
  };

  // Voice is available when Vapi is configured (secrets + assistantId) or env fallbacks exist
  const hasVoice =
    Boolean(hasVapiSecrets || process.env.NEXT_PUBLIC_VAPI_PUBLIC_KEY) &&
    Boolean(widgetSettings?.vapiSettings?.assistantId || process.env.NEXT_PUBLIC_VAPI_ASSISTANT_ID);

  const onBack = () => {
    setConversationId(null);
    setScreen("selection");
  };

  const suggestions = useMemo(() => {
    if (!widgetSettings) {
      return [];
    }

    return Object.keys(widgetSettings.defaultSuggestions).map((key) => {
      return widgetSettings.defaultSuggestions[
        key as keyof typeof widgetSettings.defaultSuggestions
      ];
    });
  }, [widgetSettings]);

  const conversation = useQuery(
    api.public.conversations.getOne,
    conversationId && contactSessionId
      ? {
          conversationId,
          contactSessionId,
        } 
      : "skip"
  );

  const messages = useThreadMessages(
    api.public.messages.getMany,
    conversation?.threadId && contactSessionId
      ? {
          threadId: conversation.threadId,
          contactSessionId,
        }
      : "skip",
    { initialNumItems: 10, stream: true },
  );

  const isSubscribed = widgetSettings?.isSubscribed ?? false;
  const uiMessages = useMemo(
    () => toUIMessages(messages.results ?? []),
    [messages.results],
  );
  const lastUiMessage = uiMessages[uiMessages.length - 1];
  const isWaitingForAIResponse =
    isSending ||
    (isSubscribed &&
      conversation?.status === "unresolved" &&
      lastUiMessage?.role === "user");

  const messageCount = messages.results?.length ?? 0;
  const isLimitReached = !isSubscribed && messageCount >= maxMessages;

  const { topElementRef, handleLoadMore, canLoadMore, isLoadingMore } = useInfiniteScroll({
    status: messages.status,
    loadMore: messages.loadMore,
    loadSize: 10,
  });

  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      message: "",
    },
  });

  const createMessage = useAction(api.public.messages.create);

  // Restore draft & unsent outbox on mount / conversation switch
  useEffect(() => {
    if (!organizationId || !conversationId) return;
    const restoredDraft = loadDraft(organizationId, conversationId);
    if (restoredDraft) {
      form.setValue("message", restoredDraft, { shouldValidate: true });
    }
    const restoredOutbox = loadOutbox(organizationId, conversationId);
    setOutbox(restoredOutbox);
  }, [organizationId, conversationId, form]);

  // Persist draft whenever message input changes
  const watchedMessage = form.watch("message");
  useEffect(() => {
    if (!organizationId || !conversationId) return;
    saveDraft(organizationId, conversationId, watchedMessage ?? "");
  }, [organizationId, conversationId, watchedMessage]);

  // Persist outbox whenever it updates
  useEffect(() => {
    if (!organizationId || !conversationId) return;
    saveOutbox(organizationId, conversationId, outbox);
  }, [organizationId, conversationId, outbox]);

  // Clean up retry timers on unmount
  useEffect(() => {
    const timers = retryTimersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const attemptSendOutboxMessage = useCallback(
    async (item: OutboxMessage, attemptNumber: number) => {
      if (!conversation || !contactSessionId) return;

      setOutbox((prev) =>
        prev.map((m) =>
          m.id === item.id
            ? {
                ...m,
                attempts: attemptNumber,
                status: attemptNumber > 1 ? "retrying" : "pending",
                lastError: undefined,
              }
            : m,
        ),
      );
      setIsSending(true);
      setSendError(null);

      try {
        await createMessage({
          threadId: conversation.threadId,
          prompt: item.text,
          contactSessionId,
          sessionToken: contactSessionToken || undefined,
          idempotencyKey: item.idempotencyKey,
        });

        setOutbox((prev) => prev.filter((m) => m.id !== item.id));
      } catch (err: any) {
        const retryable = isRetryableDeliveryError(err);
        const errorMessage =
          err?.data?.message ||
          err?.message ||
          "Unable to send message right now. Your message is saved locally.";

        if (
          retryable &&
          attemptNumber < MAX_DELIVERY_RETRIES &&
          typeof navigator !== "undefined" &&
          navigator.onLine
        ) {
          const delayMs = computeBackoffDelayMs(attemptNumber);
          setOutbox((prev) =>
            prev.map((m) =>
              m.id === item.id
                ? {
                    ...m,
                    attempts: attemptNumber,
                    status: "retrying",
                    lastError: errorMessage,
                  }
                : m,
            ),
          );
          const timer = setTimeout(() => {
            retryTimersRef.current.delete(item.id);
            void attemptSendOutboxMessage(item, attemptNumber + 1);
          }, delayMs);
          retryTimersRef.current.set(item.id, timer);
        } else {
          setSendError(errorMessage);
          setOutbox((prev) =>
            prev.map((m) =>
              m.id === item.id
                ? {
                    ...m,
                    attempts: attemptNumber,
                    status: "failed",
                    lastError: errorMessage,
                  }
                : m,
            ),
          );
        }
      } finally {
        setIsSending(false);
      }
    },
    [conversation, contactSessionId, contactSessionToken, createMessage],
  );

  // Track browser online/offline state and auto-flush queued messages on reconnect
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      setSendError(null);
      setOutbox((current) => {
        const queued = current.filter(
          (m) => m.status === "pending" || m.status === "failed",
        );
        queued.forEach((item) => {
          void attemptSendOutboxMessage(item, 1);
        });
        return current;
      });
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [attemptSendOutboxMessage]);

  const handleRetryOutbox = (id: string) => {
    const item = outbox.find((m) => m.id === id);
    if (!item) return;
    void attemptSendOutboxMessage(item, 1);
  };

  const handleDismissOutbox = (id: string) => {
    const timer = retryTimersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      retryTimersRef.current.delete(id);
    }
    setOutbox((prev) => prev.filter((m) => m.id !== id));
  };

  const onSubmit = async (values: z.infer<typeof formSchema>) => {
    if (!conversation || !contactSessionId || isLimitReached) {
      return;
    }

    const trimmed = values.message.trim();
    if (!trimmed) return;

    const idempotencyKey = createIdempotencyKey();
    const outboxItem: OutboxMessage = {
      id: idempotencyKey,
      idempotencyKey,
      text: trimmed,
      createdAt: Date.now(),
      attempts: 0,
      status: isOnline ? "pending" : "failed",
      ...(isOnline ? {} : { lastError: "Offline — will send automatically when reconnected." }),
    };

    form.reset();
    saveDraft(organizationId, conversationId, "");
    setOutbox((prev) => [...prev, outboxItem]);

    if (!isOnline) {
      setSendError("You're offline. Your message is saved locally and will send when you reconnect.");
      return;
    }

    await attemptSendOutboxMessage(outboxItem, 1);
  };

  return (
    <>
      <WidgetCallbackDialog open={callbackOpen} onOpenChange={setCallbackOpen} />
      <WidgetHeader className="flex items-center justify-between">
        <div className="flex items-center gap-x-2">
          <Button
            onClick={onBack}
            size="icon"
            variant="transparent"
          >
            <ArrowLeftIcon />
          </Button>
          <p className="font-medium">Chat</p>
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="transparent"
            className="h-8 gap-1 px-2 text-xs text-primary-foreground hover:bg-white/15 hover:text-primary-foreground"
            onClick={handleRequestHuman}
            title="Request a human specialist"
          >
            <HeadsetIcon className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Human</span>
          </Button>
          <Button
            size="sm"
            variant="transparent"
            className="h-8 gap-1 px-2 text-xs text-primary-foreground hover:bg-white/15 hover:text-primary-foreground"
            onClick={() => setCallbackOpen(true)}
            title="Request a callback"
          >
            <PhoneForwardedIcon className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Callback</span>
          </Button>
        </div>
      </WidgetHeader>
      <WidgetQueueBanner />
      {!isOnline && (
        <div className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
          <WifiOffIcon className="size-3.5 shrink-0" />
          <span>You&apos;re offline. Drafts and messages are saved locally and will send when you reconnect.</span>
        </div>
      )}
      {conversationId && contactSessionId && (
        <WidgetCallLogs
          conversationId={conversationId}
          contactSessionId={contactSessionId}
        />
      )}
      {!isSubscribed && (
        <div className="flex items-center justify-between border-b bg-muted/40 px-3 py-1.5 text-[11px] text-muted-foreground">
          <div className="flex items-center gap-1">
            <MessageSquareIcon className="size-3 text-primary" />
            <span>Messages: <strong className="font-semibold text-foreground">{messageCount}</strong> / {maxMessages}</span>
          </div>
          <span className="text-[10px] text-muted-foreground/75">Token Saver Mode (Free Tier)</span>
        </div>
      )}
      <AIConversation>
        <AIConversationContent>
          <InfiniteScrollTrigger
            canLoadMore={canLoadMore}
            isLoadingMore={isLoadingMore}
            onLoadMore={handleLoadMore}
            ref={topElementRef}
          />
          {uiMessages.map((message) => {
            const displayContent = formatDisplayMessageContent(
              message.content,
              message.role,
            );
            if (!displayContent) {
              return null;
            }
            const senderLabel =
              message.role === "user"
                ? "You"
                : message.agentName || "AI Assistant";

            return (
              <AIMessage
                from={message.role === "user" ? "user" : "assistant"}
                key={message.id}
              >
                <AIMessageContent>
                  <span
                    className={cn(
                      "text-[10px] font-medium",
                      message.role === "user"
                        ? "text-primary-foreground/80"
                        : "text-muted-foreground"
                    )}
                  >
                    {senderLabel}
                  </span>
                  <AIResponse>{displayContent}</AIResponse>
                </AIMessageContent>
                {message.role === "assistant" && (
                  <DicebearAvatar
                    imageUrl="/logo.svg"
                    seed="assistant"
                    size={32}
                  />
                )}
              </AIMessage>
            )
          })}
          {outbox.map((item) => (
            <AIMessage from="user" key={item.id}>
              <AIMessageContent>
                <span className="text-[10px] font-medium text-primary-foreground/80">
                  You
                </span>
                <AIResponse>{item.text}</AIResponse>
                <div className="mt-1 flex items-center justify-end gap-1.5 text-[10px] text-primary-foreground/90">
                  {item.status === "pending" && (
                    <span className="inline-flex items-center gap-1 opacity-90">
                      <ClockIcon className="size-2.5" />
                      Sending…
                    </span>
                  )}
                  {item.status === "retrying" && (
                    <span className="inline-flex items-center gap-1 opacity-95">
                      <RotateCwIcon className="size-2.5 animate-spin" />
                      Retrying ({item.attempts}/{MAX_DELIVERY_RETRIES})…
                    </span>
                  )}
                  {item.status === "sent" && (
                    <span className="inline-flex items-center gap-1 opacity-90">
                      <CheckIcon className="size-2.5" />
                      Sent
                    </span>
                  )}
                  {item.status === "failed" && (
                    <span className="inline-flex items-center gap-1.5">
                      <AlertCircleIcon className="size-2.5" />
                      <span>Failed</span>
                      <button
                        type="button"
                        className="underline hover:opacity-80"
                        onClick={() => handleRetryOutbox(item.id)}
                      >
                        Retry
                      </button>
                      <button
                        type="button"
                        aria-label="Dismiss failed message"
                        className="opacity-80 hover:opacity-100"
                        onClick={() => handleDismissOutbox(item.id)}
                      >
                        <XIcon className="size-2.5" />
                      </button>
                    </span>
                  )}
                </div>
              </AIMessageContent>
            </AIMessage>
          ))}
          {isWaitingForAIResponse && (
            <AIMessage from="assistant">
              <AIMessageContent>
                <span className="text-[10px] font-medium text-muted-foreground">
                  AI Assistant
                </span>
                <div className="flex items-center gap-1.5 py-0.5 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1" aria-label="Processing">
                    <span className="size-1.5 rounded-full bg-primary/70 animate-bounce [animation-delay:-0.3s]" />
                    <span className="size-1.5 rounded-full bg-primary/70 animate-bounce [animation-delay:-0.15s]" />
                    <span className="size-1.5 rounded-full bg-primary/70 animate-bounce" />
                  </span>
                  <span>Thinking...</span>
                </div>
              </AIMessageContent>
              <DicebearAvatar
                imageUrl="/logo.svg"
                seed="assistant"
                size={32}
              />
            </AIMessage>
          )}
        </AIConversationContent>
        <AIConversationScrollButton />
      </AIConversation>
      {uiMessages.length === 1 && (
        <AISuggestions className="flex w-full flex-col items-end p-2">
          {suggestions.map((suggestion) => {
            if (!suggestion) {
              return null;
            }

            return (
              <AISuggestion
                key={suggestion}
                onClick={() => {
                  form.setValue("message", suggestion, {
                    shouldValidate: true,
                    shouldDirty: true,
                    shouldTouch: true,
                  });
                  form.handleSubmit(onSubmit)();
                }}
                suggestion={suggestion}
              />
            )
          })}
        </AISuggestions>
      )}
      {sendError && (
        <div className="mx-3 my-1.5 flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive">
          <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
          <p>{sendError}</p>
        </div>
      )}
      {isLimitReached && (
        <div className="mx-3 my-1.5 flex items-start gap-2 rounded-xl border border-amber-500/20 bg-amber-500/10 p-2.5 text-xs text-amber-600 dark:text-amber-400">
          <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
          <div>
            <p className="font-medium">Message Limit Reached ({maxMessages}/{maxMessages})</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              To keep responses fast and save tokens, please connect with a live human specialist or request a callback above.
            </p>
          </div>
        </div>
      )}
      <Form {...form}>
          <AIInput
            className="rounded-none border-x-0 border-b-0"
            onSubmit={form.handleSubmit(onSubmit)}
          >
            <FormField
              control={form.control}
              disabled={conversation?.status === "resolved" || isLimitReached}
              name="message"
              render={({ field }) => (
                <AIInputTextarea
                  disabled={conversation?.status === "resolved" || isLimitReached}
                  onChange={field.onChange}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      form.handleSubmit(onSubmit)();
                    }
                  }}
                  placeholder={
                    conversation?.status === "resolved"
                      ? "This conversation has been resolved."
                      : isLimitReached
                      ? `Message limit reached (${maxMessages}/${maxMessages}). Please request human support.`
                      : "Type your message..."
                  }
                  value={field.value}
                />
              )}
            />
            <AIInputToolbar>
              <AIInputTools>
                <DictationButton
                  disabled={conversation?.status === "resolved" || isLimitReached}
                  onTranscript={(text) => {
                    const current = form.getValues("message") ?? "";
                    const next = current.trim() ? `${current.trimEnd()} ${text}` : text;
                    form.setValue("message", next, {
                      shouldValidate: true,
                      shouldDirty: true,
                      shouldTouch: true,
                    });
                  }}
                />
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className={cn(
                    "h-8 w-8 transition-colors",
                    hasVoice ? "text-primary hover:bg-primary/10" : "text-muted-foreground hover:text-foreground"
                  )}
                  onClick={() => setScreen("voice")}
                  aria-label="Switch to voice call"
                  title="Switch to voice call"
                >
                  <PhoneCallIcon className="h-4 w-4" />
                </Button>
              </AIInputTools>
              <AIInputSubmit
                disabled={conversation?.status === "resolved" || isLimitReached || isSending || !form.formState.isValid}
                status={isSending ? "submitted" : "ready"}
                type="submit"
              />
            </AIInputToolbar>
          </AIInput>
      </Form>
    </>
  );
};
