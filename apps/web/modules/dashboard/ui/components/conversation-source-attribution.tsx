"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@workspace/backend/_generated/api";
import { Id } from "@workspace/backend/_generated/dataModel";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import {
  FileTextIcon,
  LayersIcon,
  SparklesIcon,
  Volume2Icon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronUpIcon,
  ActivityIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { cn } from "@workspace/ui/lib/utils";

interface Props {
  conversationId: Id<"conversations">;
}

export const ConversationSourceAttribution = ({ conversationId }: Props) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [activeTraceId, setActiveTraceId] = useState<string | null>(null);

  const lineageRecords = useQuery(api.private.audit.getLineageByConversation, {
    conversationId,
  });

  const traceEvents = useQuery(
    api.private.audit.getAuditEventsByTrace,
    activeTraceId ? { traceId: activeTraceId } : "skip",
  );

  if (!lineageRecords || lineageRecords.length === 0) {
    return null;
  }

  const latestRecord = lineageRecords[0];
  const latestEvidenceCount = latestRecord?.retrievedEvidence?.length || 0;
  const totalEvidenceItems = lineageRecords.reduce(
    (acc, r) => acc + (r.retrievedEvidence?.length || 0),
    0,
  );

  return (
    <div className="relative shrink-0 border-b bg-card/80 px-3 py-2 backdrop-blur-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <LayersIcon className="size-3.5" />
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="whitespace-nowrap text-xs font-semibold text-foreground">
              RAG Lineage
            </span>
            <Badge
              variant="outline"
              className="shrink-0 whitespace-nowrap border-emerald-500/20 bg-emerald-500/10 text-[10px] font-medium text-emerald-600"
            >
              <CheckCircle2Icon className="mr-1 size-3" />
              {latestEvidenceCount}{" "}
              {latestEvidenceCount === 1 ? "Grounded Source" : "Grounded Sources"}
            </Badge>
            {lineageRecords.length > 1 && (
              <span className="whitespace-nowrap text-[10px] text-muted-foreground">
                ({totalEvidenceItems} total across {lineageRecords.length} queries)
              </span>
            )}
            {latestRecord?.channel === "voice" && (
              <Badge
                variant="outline"
                className="shrink-0 whitespace-nowrap border-cyan-500/20 bg-cyan-500/10 text-[10px] text-cyan-600"
              >
                <Volume2Icon className="mr-1 size-3" />
                Voice
              </Badge>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {latestRecord?.traceId && (
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1 border-muted-foreground/20 px-2 text-[11px]"
              onClick={() => setActiveTraceId(latestRecord.traceId)}
              title={`Trace: ${latestRecord.traceId}`}
            >
              <ActivityIcon className="size-3 text-primary" />
              <span className="hidden sm:inline font-mono">
                {latestRecord.traceId.slice(0, 12)}…
              </span>
            </Button>
          )}
          <Button
            size="sm"
            variant={isExpanded ? "secondary" : "ghost"}
            className="h-7 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
            onClick={() => setIsExpanded(!isExpanded)}
          >
            {isExpanded ? (
              <>
                Hide <ChevronUpIcon className="size-3" />
              </>
            ) : (
              <>
                Sources ({latestEvidenceCount})
                <ChevronDownIcon className="size-3" />
              </>
            )}
          </Button>
        </div>
      </div>

      {/* Bounded in-flow drawer: never overlaps chat messages and never pushes the composer off-screen */}
      {isExpanded && latestRecord && (
        <div className="mt-2 max-h-[220px] overflow-y-auto border-t bg-background/95 pt-2.5 pb-1">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span className="min-w-0 truncate">
              Query: <strong className="text-foreground">&ldquo;{latestRecord.userQuery}&rdquo;</strong>
            </span>
            <span className="shrink-0">
              Strategy:{" "}
              <Badge variant="secondary" className="font-mono text-[10px]">
                {latestRecord.effectiveStrategy}
              </Badge>
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {latestRecord.retrievedEvidence.map((ev, idx) => (
              <div
                key={idx}
                className="rounded-lg border bg-card p-2.5 text-xs shadow-xs"
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <FileTextIcon className="size-3.5 shrink-0 text-primary" />
                    <span className="truncate font-semibold text-foreground">
                      {ev.documentName}
                    </span>
                  </div>
                  <Badge variant="outline" className="shrink-0 font-mono text-[9px]">
                    Score: {ev.score.toFixed(2)}
                  </Badge>
                </div>

                <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                  {ev.pageNumber && (
                    <span className="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground">
                      Page {ev.pageNumber}
                    </span>
                  )}
                  {ev.section && (
                    <span
                      className="max-w-[200px] truncate rounded bg-muted px-1.5 py-0.5"
                      title={ev.section}
                    >
                      {ev.section}
                    </span>
                  )}
                  {ev.chunkId && (
                    <span
                      className="max-w-[140px] truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[9px] text-muted-foreground"
                      title={ev.chunkId}
                    >
                      {ev.chunkId}
                    </span>
                  )}
                  <span className="text-[9px] font-semibold uppercase text-primary/80">
                    {ev.contentType}
                  </span>
                </div>

                <p className="line-clamp-3 rounded border border-muted/40 bg-muted/30 p-1.5 text-[11px] italic text-muted-foreground/90">
                  &ldquo;{ev.snippet}&rdquo;
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Trace Audit Trail Modal */}
      <Dialog
        open={Boolean(activeTraceId)}
        onOpenChange={(open) => {
          if (!open) setActiveTraceId(null);
        }}
      >
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <ShieldCheckIcon className="size-5 text-primary" />
              Centralized Audit Trail: {activeTraceId}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Correlated end-to-end processing stages, timestamps, token usage, and security evaluations.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2">
            {traceEvents?.map((evt, i) => (
              <div
                key={i}
                className="flex items-start gap-3 rounded-lg border bg-muted/20 p-2.5 text-xs"
              >
                <div
                  className={cn(
                    "mt-0.5 h-2 w-2 rounded-full",
                    evt.status === "success"
                      ? "bg-emerald-500"
                      : evt.status === "blocked"
                        ? "bg-red-500"
                        : "bg-amber-500",
                  )}
                />
                <div className="flex-1 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-foreground">
                      {evt.stage}
                    </span>
                    <span className="text-[10px] text-muted-foreground font-mono">
                      {new Date(evt.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                    <span>Type: {evt.eventType}</span>
                    <span>Channel: {evt.channel}</span>
                    {evt.latencyMs !== undefined && (
                      <span>Latency: {evt.latencyMs}ms</span>
                    )}
                    {evt.outputTokens !== undefined && (
                      <span>Tokens: {evt.outputTokens}</span>
                    )}
                  </div>
                  {evt.error && (
                    <p className="text-[11px] text-red-500 font-medium">
                      Error: {evt.error}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};

