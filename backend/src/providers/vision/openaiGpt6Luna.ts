import { ensureLive, fetchJson, isLiveKey, keyOrThrow } from "../helpers";
import type { ProviderDeps, VisionProvider, VisionRequest, VisionResult } from "../types";
import { extractOpenAiContent, openAiImagePart, parseVisionJson, visionPrompt } from "./visionShared";

export const OPENAI_GPT6_LUNA_MODEL = "gpt-6-luna";
export const OPENAI_GPT6_LUNA_GATEWAY_MODEL = "openai/gpt-6-luna";

export class OpenAiGpt6LunaVisionProvider implements VisionProvider {
  readonly id = "openai_gpt6_luna";
  readonly stage = "vision" as const;
  readonly displayName = "GPT-6 Luna vision (structured JSON)";
  readonly costMicrosPerCall = 150;
  readonly live: boolean;
  private readonly deps: ProviderDeps;

  constructor(deps: ProviderDeps) {
    this.deps = deps;
    this.live = isLiveKey(deps.env, "OPENAI_API_KEY");
  }

  async classify(request: VisionRequest): Promise<VisionResult> {
    ensureLive(this.live, this.id);
    const apiKey = keyOrThrow(this.deps.env, this.id, "OPENAI_API_KEY");
    const parts: Array<Record<string, unknown>> = [{ type: "text", text: visionPrompt(request) }];
    const image = openAiImagePart(request);
    if (image !== null) parts.push(image);
    const payload = await fetchJson(this.id, this.deps.fetch, "https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        model: OPENAI_GPT6_LUNA_MODEL,
        messages: [{ role: "user", content: parts }],
        response_format: { type: "json_object" },
        max_tokens: 1024,
      }),
    });
    return parseVisionJson(this.id, true, extractOpenAiContent(payload));
  }
}
