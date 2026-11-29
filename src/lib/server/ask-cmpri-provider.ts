import "server-only";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { cloudflareConfig, PRIORITY_MODEL, WorkersAiError } from "./cloudflare-ai";

export { cloudflareConfig as askWorkersConfig } from "./cloudflare-ai";

export function askWorkersModel(model = PRIORITY_MODEL) {
  const config = cloudflareConfig();
  if (!config) throw new WorkersAiError("Ask CMPRI is unavailable. Configure CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN on the server.", 503);
  return createOpenAICompatible({
    name: "cloudflare-workers-ai",
    apiKey: config.apiKey,
    baseURL: config.baseURL + "/v1",
    supportsStructuredOutputs: true,
  }).chatModel(model);
}
