import { ensureLive, envGet, fetchJson } from "../helpers";
import { ProviderError, type ProviderDeps, type VisionProvider, type VisionRequest, type VisionResult } from "../types";
import { extractOpenAiContent, openAiImagePart, parseVisionJson, visionPrompt } from "./visionShared";

/**
 * Rork AI gateway vision. Model chosen from the live Vercel AI Gateway catalogue
 * (rork skills app-ai-text-api model-discovery.md): `anthropic/claude-haiku-5.5`
 * carries vision + structured-output tags and is the cheapest Haiku-tier id there.
 */
export const RORK_GATEWAY_VISION_MODEL = "anthropic/claude-haiku-5.5";

export class RorkGatewayVisionProvider implements VisionProvider {
  readonly id = "rork_gateway";
  readonly stage = "vision" as const;
  readonly displayName = `Rork gateway vision (${RORK_GATEWAY_VISION_MODEL})`;
  readonly costMicrosPerCall = 120;
  readonly live: boolean;
  private readonly deps: ProviderDeps;

  constructor(deps: ProviderDeps) {
    this.deps = deps;
    const hasKey = envGet(deps.env, "EXPO_PUBLIC_RORK_TOOLKIT_SECRET_KEY") !== undefined;
    const hasUrl = envGet(deps.env, "EXPO_PUBLIC_TOOLKIT_URL") !== undefined;
    this.live = hasKey && hasUrl;
  }

  async classify(request: VisionRequest): Promise<VisionResult> {
    ensureLive(this.live, this.id);
    const base = envGet(this.deps.env, "EXPO_PUBLIC_TOOLKIT_URL");
    const secret = envGet(this.deps.env, "EXPO_PUBLIC_RORK_TOOLKIT_SECRET_KEY");
    if (base === undefined || secret === undefined) {
      throw new ProviderError(this.id, "provider_not_live", "rork_gateway needs EXPO_PUBLIC_TOOLKIT_URL and EXPO_PUBLIC_RORK_TOOLKIT_SECRET_KEY");
    }
    const url = `${base.replace(/\/+$/, "")}/v2/vercel/v1/chat/completions`;
    const parts: Array<Record<string, unknown>> = [{ type: "text", text: visionPrompt(request) }];
    const image = openAiImagePart(request);
    if (image !== null) parts.push(image);
    const payload = await fetchJson(this.id, this.deps.fetch, url, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ model: RORK_GATEWAY_VISION_MODEL, messages: [{ role: "user", content: parts }], max_tokens: 1024 }),
    });
    return parseVisionJson(this.id, true, extractOpenAiContent(payload));
  }
}
