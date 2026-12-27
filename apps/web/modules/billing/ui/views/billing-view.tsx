"use client";

import { PricingTable } from "../components/pricing-table";
import { CheckIcon, MinusIcon } from "lucide-react";

const PLAN_FEATURES: Array<{
  name: string;
  description: string;
  free: boolean;
  pro: boolean;
}> = [
  {
    name: "Embeddable Chat Widget",
    description:
      "Zero-dependency chat widget, offline drafts, retry backoff, idempotent delivery, and 24h in-memory sessions.",
    free: true,
    pro: true,
  },
  {
    name: "Team Access",
    description:
      "Multi-operator dashboard, support queue routing, roles, and organization member management.",
    free: true,
    pro: true,
  },
  {
    name: "Voice-to-Text Dictation",
    description:
      "Built-in microphone dictation in both operator dashboard and customer chat box.",
    free: true,
    pro: true,
  },
  {
    name: "Human Support Queue",
    description:
      "Standard FIFO queue, callback scheduling, and instant live escalation alerts.",
    free: true,
    pro: true,
  },
  {
    name: "AI Customer Support",
    description:
      "Unlimited AI chat replies with RAG grounding, queue-time responses, and operator response enhancement.",
    free: false,
    pro: true,
  },
  {
    name: "Knowledge Base",
    description:
      "Hybrid RAG uploads (PDF/CSV/JSON/MD/Images), malware scanning, conflict detection, and source citations.",
    free: false,
    pro: true,
  },
  {
    name: "Voice Agent",
    description:
      "Vapi WebRTC voice assistant with ElevenLabs multilingual TTS/STT.",
    free: false,
    pro: true,
  },
  {
    name: "Phone System",
    description:
      "Live mid-call controls (Mute AI, Speak, Transfer, End Call), inbound lines, and automatic call log summaries.",
    free: false,
    pro: true,
  },
  {
    name: "AI Quality & Evaluations",
    description:
      "Automated LLM-as-a-Judge auditing (Rubric v2026.1) with faithfulness scores and human review workflow.",
    free: false,
    pro: true,
  },
  {
    name: "Priority Queue & Summaries",
    description:
      "Priority escalation routing with AI-generated context summaries for human specialists.",
    free: false,
    pro: true,
  },
  {
    name: "Tenant Secret Isolation",
    description:
      "Per-organization credential isolation via AWS Secrets Manager and strict RAG namespaces.",
    free: false,
    pro: true,
  },
];

export const BillingView = () => {
  return (
    <div className="flex min-h-screen flex-col bg-muted p-6 md:p-8">
      <div className="mx-auto w-full max-w-screen-md space-y-8">
        <div className="space-y-2">
          <h1 className="text-2xl font-bold tracking-tight md:text-4xl">
            Plans & Billing
          </h1>
          <p className="text-sm text-muted-foreground">
            Choose the plan that&apos;s right for your organization. Switch to{" "}
            <strong className="font-medium text-foreground">Annual</strong> billing for the best value.
          </p>
        </div>

        <PricingTable />

        {/* Feature descriptions & comparison (Clerk's PricingTable hides descriptions on cards) */}
        <div className="overflow-hidden rounded-lg border bg-background">
          <div className="border-b px-5 py-4">
            <h2 className="text-base font-semibold text-foreground">
              What&apos;s included in each plan
            </h2>
            <p className="text-xs text-muted-foreground">
              Full feature details for Free and Pro workspaces.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="px-5 py-3 font-medium">Feature</th>
                  <th className="px-4 py-3 text-center font-medium">Free</th>
                  <th className="px-4 py-3 text-center font-semibold text-primary">
                    Pro
                  </th>
                </tr>
              </thead>
              <tbody>
                {PLAN_FEATURES.map((item) => (
                  <tr
                    key={item.name}
                    className="border-b last:border-b-0 hover:bg-muted/20"
                  >
                    <td className="px-5 py-3">
                      <p className="font-medium text-foreground">{item.name}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {item.description}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-center align-middle">
                      {item.free ? (
                        <CheckIcon className="mx-auto size-4 text-emerald-600" />
                      ) : (
                        <MinusIcon className="mx-auto size-4 text-muted-foreground/40" />
                      )}
                    </td>
                    <td className="px-4 py-3 text-center align-middle">
                      {item.pro ? (
                        <CheckIcon className="mx-auto size-4 text-primary" />
                      ) : (
                        <MinusIcon className="mx-auto size-4 text-muted-foreground/40" />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
