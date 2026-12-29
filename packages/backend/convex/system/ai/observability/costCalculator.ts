/**
 * AI Cost Calculator & Token Forecasting Engine
 *
 * Estimates per-call USD cost, per-session cost breakdowns, and weekly/monthly
 * projected token spend across OpenAI models.
 */

export const MODEL_RATES_PER_1M: Record<string, { input: number; output: number }> = {
  "gpt-6-luna": { input: 0.15, output: 0.60 },
  "gpt-4o-mini": { input: 0.15, output: 0.60 },
  "gpt-4.1-mini": { input: 0.40, output: 1.60 },
  "gpt-4.1-nano": { input: 0.10, output: 0.40 },
  "gpt-5-mini": { input: 0.25, output: 2.00 },
  "gpt-4o": { input: 2.50, output: 10.00 },
  "text-embedding-3-small": { input: 0.02, output: 0.00 },
};

export interface CallTokenUsage {
  model: string;
  inputTokens: number;
  outputTokens?: number;
  label?: string;
}

export interface SessionCostBreakdown {
  totalCalls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  totalCostUsd: number;
  perCall: Array<{
    label: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
  }>;
}

export interface CostPrediction {
  avgTokensPerSession: number;
  avgCostPerSessionUsd: number;
  dailySessions: number;
  weeklyTokens: number;
  weeklyCostUsd: number;
  monthlyTokens: number;
  monthlyCostUsd: number;
}

export function estimateCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number = 0
): number {
  const rates = MODEL_RATES_PER_1M[model] ?? MODEL_RATES_PER_1M["gpt-4o-mini"]!;
  const inputCost = (inputTokens / 1_000_000) * rates.input;
  const outputCost = (outputTokens / 1_000_000) * rates.output;
  return Number((inputCost + outputCost).toFixed(6));
}

/**
 * Computes total and per-call token usage and USD cost for a single user session.
 */
export function calculateSessionCostBreakdown(
  calls: CallTokenUsage[]
): SessionCostBreakdown {
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd = 0;

  const perCall = calls.map((call, idx) => {
    const out = call.outputTokens ?? 0;
    const costUsd = estimateCostUsd(call.model, call.inputTokens, out);
    totalInputTokens += call.inputTokens;
    totalOutputTokens += out;
    totalCostUsd += costUsd;
    return {
      label: call.label ?? `call_${idx + 1}`,
      model: call.model,
      inputTokens: call.inputTokens,
      outputTokens: out,
      costUsd,
    };
  });

  return {
    totalCalls: calls.length,
    totalInputTokens,
    totalOutputTokens,
    totalTokens: totalInputTokens + totalOutputTokens,
    totalCostUsd: Number(totalCostUsd.toFixed(6)),
    perCall,
  };
}

/**
 * Forecasts weekly (7-day) and monthly (30-day) token consumption and USD spend
 * from observed average session cost and expected daily session volume.
 */
export function predictTokenCosts(args: {
  avgTokensPerSession: number;
  avgCostPerSessionUsd: number;
  dailySessions: number;
}): CostPrediction {
  const daily = Math.max(0, args.dailySessions);
  const weeklySessions = daily * 7;
  const monthlySessions = daily * 30;

  return {
    avgTokensPerSession: Math.round(args.avgTokensPerSession),
    avgCostPerSessionUsd: Number(args.avgCostPerSessionUsd.toFixed(6)),
    dailySessions: daily,
    weeklyTokens: Math.round(args.avgTokensPerSession * weeklySessions),
    weeklyCostUsd: Number((args.avgCostPerSessionUsd * weeklySessions).toFixed(4)),
    monthlyTokens: Math.round(args.avgTokensPerSession * monthlySessions),
    monthlyCostUsd: Number((args.avgCostPerSessionUsd * monthlySessions).toFixed(4)),
  };
}
