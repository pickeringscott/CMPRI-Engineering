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
    transformRequestBody: ({ response_format: format, ...body }) => {
      // GLM supports tool calling. For its final structured answer, use the
      // SDK schema as an instruction and let the SDK validate the result.
      if (model !== PRIORITY_MODEL || !format) return { ...body, response_format: format };
      const schema = format.json_schema?.schema;
      const instruction = schema
        ? "After any tool calls, return only a JSON object matching this schema: " + JSON.stringify(schema)
        : "After any tool calls, return only a JSON object.";
      const [first, ...rest] = body.messages;
      const messages = first?.role === "system"
        ? [{ ...first, content: first.content + "\n\n" + instruction }, ...rest]
        : [{ role: "system", content: instruction }, ...body.messages];
      return { ...body, messages };
    },
  }).chatModel(model);
}
