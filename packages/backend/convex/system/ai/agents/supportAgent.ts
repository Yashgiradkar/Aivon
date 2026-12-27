import { Agent } from "@convex-dev/agent";
import { components } from "../../../_generated/api";
import { SUPPORT_AGENT_PROMPT } from "../constants";
import { AI_MODELS } from "../routing/models";

export const supportAgent = new Agent(components.agent, {
  chat: AI_MODELS.primary as ConstructorParameters<typeof Agent>[1]["chat"],
  instructions: SUPPORT_AGENT_PROMPT,
  maxSteps: 5,
});
