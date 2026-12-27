"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "@workspace/backend/_generated/api";
import { Id } from "@workspace/backend/_generated/dataModel";
import { toast } from "sonner";
import { PhoneCallIcon } from "lucide-react";

/**
 * Global real-time listener mounted inside DashboardLayout.
 * Whenever a new customer enters the waiting queue (including mid-call Vapi
 * voice escalations), displays an actionable popup with a one-click button
 * to attend the call and take over from the AI immediately.
 */
export const IncomingEscalationAlert = () => {
  const router = useRouter();
  const waitingEntries = useQuery(api.private.queue.getQueueList, {
    status: "waiting",
  });
  const attendEntry = useMutation(api.private.queue.attendQueueEntry);
  const controlLiveCall = useAction(api.private.vapi.controlLiveCall);

  const seenIdsRef = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (!waitingEntries) return;

    // Seed initial IDs so historical waiting entries don't spam on page load
    if (seenIdsRef.current === null) {
      seenIdsRef.current = new Set(waitingEntries.map((e) => e._id));
      return;
    }

    const handleAttend = async (queueEntryId: Id<"supportQueue">) => {
      try {
        const result = await attendEntry({ queueEntryId });
        if (result.liveCallId) {
          await controlLiveCall({
            callId: result.liveCallId,
            command: "mute_assistant",
          }).catch(() => {
            // Non-fatal: operator still lands on live call controls
          });
        }
        toast.success("Connected to customer escalation");
        router.push(`/conversations/${result.conversationId}`);
      } catch (err) {
        console.error(err);
        toast.error("Failed to attend incoming call");
      }
    };

    for (const entry of waitingEntries) {
      if (seenIdsRef.current.has(entry._id)) continue;
      seenIdsRef.current.add(entry._id);

      toast(
        entry.priority === "urgent"
          ? `Incoming Voice Escalation: ${entry.customerName}`
          : `New Support Request: ${entry.customerName}`,
        {
          description:
            entry.aiSummary ||
            "Customer requested to speak with a human specialist.",
          duration: 20000,
          icon: <PhoneCallIcon className="size-4 text-emerald-500" />,
          action: {
            label: "Connect Call",
            onClick: () => {
              void handleAttend(entry._id);
            },
          },
        },
      );
    }
  }, [waitingEntries, attendEntry, controlLiveCall, router]);

  return null;
};
