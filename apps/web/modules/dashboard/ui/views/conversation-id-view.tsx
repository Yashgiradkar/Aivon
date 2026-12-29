"use client";

import { useInfiniteScroll } from "@workspace/ui/hooks/use-infinite-scroll";
import { InfiniteScrollTrigger } from "@workspace/ui/components/infinite-scroll-trigger";
import { toUIMessages, useThreadMessages } from "@convex-dev/agent/react";
import { api } from "@workspace/backend/_generated/api";
import { Id } from "@workspace/backend/_generated/dataModel";
import { Button } from "@workspace/ui/components/button";
import { useAction, useMutation, useQuery } from "convex/react";
import { MoreHorizontalIcon, PhoneCallIcon, Wand2Icon } from "lucide-react";
import {
  AIConversation,
  AIConversationContent,
  AIConversationScrollButton,
} from "@workspace/ui/components/ai/conversation";
import {
  AIInput,
  AIInputButton,
  AIInputSubmit,
  AIInputTextarea,
  AIInputToolbar,
  AIInputTools,
} from "@workspace/ui/components/ai/input";
import {
  AIMessage,
  AIMessageContent,
} from "@workspace/ui/components/ai/message";
import { Form, FormField } from "@workspace/ui/components/form";
import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { DicebearAvatar } from "@workspace/ui/components/dicebear-avatar";
import { DictationButton } from "@workspace/ui/components/dictation-button";
import dynamic from "next/dynamic";
import { ConversationStatusButton } from "../components/conversation-status-button";
import { ContactPanel } from "../components/contact-panel";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui/components/sheet";

const ConversationCallLogs = dynamic(
  () => import("../components/conversation-call-logs").then((mod) => mod.ConversationCallLogs),
  { ssr: false }
);

const ConversationSourceAttribution = dynamic(
  () =>
    import("../components/conversation-source-attribution").then(
      (mod) => mod.ConversationSourceAttribution
    ),
  { ssr: false }
);

const AIResponse = dynamic(
  () => import("@workspace/ui/components/ai/response").then((mod) => mod.AIResponse),
  {
    ssr: false,
    loading: () => (
      <span className="inline-block h-4 w-24 animate-pulse rounded bg-current/15 align-middle" />
    ),
  }
);
import { useState } from "react";
import { cn, formatDisplayMessageContent } from "@workspace/ui/lib/utils";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { toast } from "sonner";
import { SparklesIcon, MessageSquareIcon } from "lucide-react";

const formSchema = z.object({
  message: z.string().min(1, "Message is required"),
});

export const ConversationIdView = ({
  conversationId,
}: {
  conversationId: Id<"conversations">,
}) => {
  const conversation = useQuery(api.private.conversations.getOne, {
    conversationId,
  });

  const widgetSettings = useQuery(api.private.widgetSettings.getOne);
  const maxMessages = widgetSettings?.maxMessagesPerConversation ?? 20;

  const messages = useThreadMessages(
    api.private.messages.getMany,
    conversation?.threadId ? { threadId: conversation.threadId } : "skip",
    { initialNumItems: 10, }
  );

  const isSubscribed = widgetSettings?.isSubscribed ?? false;
  const messageCount = messages.results?.length ?? 0;
  const isLimitReached = !isSubscribed && messageCount >= maxMessages;

  const {
    topElementRef,
    handleLoadMore,
    canLoadMore,
    isLoadingMore,
  } = useInfiniteScroll({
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

  const [isEnhancing, setIsEnhancing] = useState(false);
  const enhanceResponse = useAction(api.private.messages.enhanceResponse);
  const handleEnhanceResponse = async () => {
    setIsEnhancing(true);
    const currentValue = form.getValues("message");

    try {
      const response = await enhanceResponse({ prompt: currentValue });

      form.setValue("message", response);
    } catch (error) {
      toast.error("Something went wrong");
      console.error(error);
    } finally {
      setIsEnhancing(false);
    }
  }

  const createMessage = useMutation(api.private.messages.create);
  const onSubmit = async (values: z.infer<typeof formSchema>) => {
    try {
      await createMessage({
        conversationId,
        prompt: values.message,
      });

      form.reset();
    } catch (error) {
      toast.error("Failed to send message");
      console.error(error);
    }
  };

  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const updateConversationStatus = useMutation(api.private.conversations.updateStatus);
  const handleToggleStatus = async () => {
    if (!conversation) {
      return;
    }

    setIsUpdatingStatus(true);

    let newStatus: "unresolved" | "resolved" | "escalated";

    // Cycle through states: unresolved -> escalated -> resolved -> unresolved
    if (conversation.status === "unresolved") {
      newStatus = "escalated";
    } else if (conversation.status === "escalated") {
      newStatus = "resolved"
    } else {
      newStatus = "unresolved"
    }

    try {
      await updateConversationStatus({
        conversationId,
        status: newStatus,
      });
    } catch (error) {
      toast.error("Failed to send message");
      console.error(error);
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const [isInitiatingCall, setIsInitiatingCall] = useState(false);
  const initiateCallFromChat = useMutation(api.private.queue.initiateCallFromChat);
  const handleInitiateCall = async () => {
    if (!conversation) {
      return;
    }

    setIsInitiatingCall(true);
    try {
      await initiateCallFromChat({ conversationId });
      toast.success("Voice call invite sent. The customer can click Connect Call now.");
    } catch (error) {
      const msg =
        (error as { data?: { message?: string }; message?: string })?.data?.message ||
        "Failed to send voice call invite";
      toast.error(msg);
      console.error(error);
    } finally {
      setIsInitiatingCall(false);
    }
  };

  if (conversation === undefined || messages.status === "LoadingFirstPage") {
    return <ConversationIdViewLoading />
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-muted">
      <header className="flex shrink-0 items-center justify-between border-b bg-background p-2.5">
        <div className="flex items-center gap-2">
          <Sheet>
            <SheetTrigger asChild>
              <Button
                size="sm"
                variant="ghost"
                title="View contact details"
                aria-label="View contact details"
              >
                <MoreHorizontalIcon />
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="flex w-full max-w-sm flex-col p-0 sm:max-w-md">
              <SheetHeader className="shrink-0 border-b px-4 py-3 text-left">
                <SheetTitle className="text-sm font-semibold">Contact Details</SheetTitle>
                <SheetDescription className="text-xs">
                  Customer info, device details, location, and session metadata.
                </SheetDescription>
              </SheetHeader>
              <div className="min-h-0 flex-1 overflow-y-auto">
                <ContactPanel />
              </div>
            </SheetContent>
          </Sheet>
          {!isSubscribed && (
            <div className="flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground">
              <MessageSquareIcon className="size-3 text-primary" />
              <span>Messages: <strong className="font-semibold text-foreground">{messageCount}</strong> / {maxMessages}</span>
              <span className="hidden sm:inline text-[10px] text-muted-foreground/80">(Free Token Saver)</span>
            </div>
          )}
        </div>
        {!!conversation && (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 gap-1.5 border-emerald-500/30 text-emerald-700 hover:bg-emerald-500/10 hover:text-emerald-800 dark:text-emerald-300"
              onClick={handleInitiateCall}
              disabled={isInitiatingCall || conversation.status === "resolved"}
              title="Send a voice call invite to this customer"
            >
              <PhoneCallIcon className="size-3.5" />
              <span className="hidden sm:inline">
                {isInitiatingCall ? "Calling..." : "Call"}
              </span>
            </Button>
            <ConversationStatusButton
              onClick={handleToggleStatus}
              status={conversation.status}
              disabled={isUpdatingStatus}
            />
          </div>
        )}
      </header>

      <div className="relative z-20 shrink-0">
        <ConversationCallLogs conversationId={conversationId} />
        <ConversationSourceAttribution conversationId={conversationId} />
      </div>

      <AIConversation className="min-h-0 flex-1 overflow-y-auto">
        <AIConversationContent>
          <InfiniteScrollTrigger
            canLoadMore={canLoadMore}
            isLoadingMore={isLoadingMore}
            onLoadMore={handleLoadMore}
            ref={topElementRef}
          />
          {toUIMessages(messages.results ?? [])?.map((message) => {
            const displayContent = formatDisplayMessageContent(
              message.content,
              message.role,
            );
            if (!displayContent) {
              return null;
            }
            const isCustomer = message.role === "user";
            const senderLabel = isCustomer
              ? "Customer"
              : message.agentName || "AI Assistant";

            return (
              <AIMessage
                // In reverse, because we are watching from "assistant" perspective
                from={isCustomer ? "assistant" : "user"}
                key={message.id}
              >
                <AIMessageContent>
                  <span
                    className={cn(
                      "text-[10px] font-medium",
                      isCustomer
                        ? "text-muted-foreground"
                        : "text-primary-foreground/80"
                    )}
                  >
                    {senderLabel}
                  </span>
                  <AIResponse>
                    {displayContent}
                  </AIResponse>
                </AIMessageContent>
                {isCustomer && (
                  <DicebearAvatar
                    seed={conversation?.contactSessionId ?? "user"}
                    size={32}
                  />
                )}
              </AIMessage>
            );
          })}
        </AIConversationContent>
        <AIConversationScrollButton />
      </AIConversation>
      
      {isLimitReached && (
        <div className="mx-2 mb-1 shrink-0 rounded-lg border border-amber-500/20 bg-amber-500/10 p-2 text-xs text-amber-500">
          <strong>Note:</strong> Conversation token limit of {maxMessages} messages reached.
        </div>
      )}

      <div className="shrink-0 p-2">
        <Form {...form}>
          <AIInput onSubmit={form.handleSubmit(onSubmit)}>
            <FormField
              control={form.control}
              disabled={conversation?.status === "resolved"}
              name="message"
              render={({ field }) => (
                <AIInputTextarea
                  disabled={
                    conversation?.status === "resolved" ||
                    form.formState.isSubmitting ||
                    isEnhancing
                  }
                  onChange={field.onChange}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      form.handleSubmit(onSubmit)();
                    }
                  }}
                  placeholder={
                    conversation?.status === "resolved"
                      ? "This conversation has been resolved"
                      : "Type your response as an operator..."
                  }
                  value={field.value}
                />
              )}
            />
            <AIInputToolbar>
              <AIInputTools>
                <AIInputButton
                  onClick={handleEnhanceResponse}
                  disabled={
                    conversation?.status === "resolved" || 
                    isEnhancing || 
                    !form.formState.isValid
                  }
                >
                  <Wand2Icon />
                  {isEnhancing ? "Enhancing..." : "Enhance"}
                </AIInputButton>
                <DictationButton
                  showLabel
                  disabled={
                    conversation?.status === "resolved" ||
                    form.formState.isSubmitting ||
                    isEnhancing
                  }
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
              </AIInputTools>
              <AIInputSubmit
                disabled={
                  conversation?.status === "resolved" ||
                  !form.formState.isValid ||
                  form.formState.isSubmitting ||
                  isEnhancing
                }
                status="ready"
                type="submit"
              />
            </AIInputToolbar>
          </AIInput>
        </Form>
      </div>
    </div>
  );
};

export const ConversationIdViewLoading = () => {
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-muted">
      <header className="flex shrink-0 items-center justify-between border-b bg-background p-2.5">
        <Button disabled size="sm" variant="ghost">
          <MoreHorizontalIcon />
        </Button>
      </header>
      <AIConversation className="min-h-0 flex-1 overflow-y-auto">
        <AIConversationContent>
          {Array.from({ length: 8 }, (_, index) => {
            const isUser = index % 2 === 0;
            const widths = ["w-48", "w-60", "w-72"];
            const width = widths[index % widths.length];

            return (
              <div
                className={cn(
                  "group flex w-full items-end justify-end gap-2 py-2 [&>div]:max-w-[80%]",
                  isUser ? "is-user" : "is-assistant flex-row-reverse"
                )}
                key={index}
              >
                <Skeleton className={`h-9 ${width} rounded-lg bg-neutral-200`} />
                <Skeleton className="size-8 rounded-full bg-neutral-200" />
              </div>
            );
          })}
        </AIConversationContent>
      </AIConversation>

      <div className="shrink-0 p-2">
        <AIInput>
          <AIInputTextarea
            disabled
            placeholder="Type your response as an operator..."
          />
          <AIInputToolbar>
            <AIInputTools />
            <AIInputSubmit disabled status="ready" />
          </AIInputToolbar>
        </AIInput>
      </div>
    </div>
  );
};
