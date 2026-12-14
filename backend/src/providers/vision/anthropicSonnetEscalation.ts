import { ensureLive, fetchJson, isLiveKey, keyOrThrow } from "../helpers";
import { ProviderError, type ProviderDeps, type VisionProvider, type VisionRequest, type VisionResult } from "../types";
import { extractAnthropicContent, parseVisionJson, visionPrompt } from "./visionShared";

export const ANTHROPIC_SONNET_MODEL = "claude-sonnet-5-5";
export const ANTHROPIC_SONNET_GATEWAY_MODEL = "anthropic/claude-sonnet-5.5";

/**
 * Escalation adapter: intended for confidence < 0.75 or multi-item disambiguation.
 * When the caller supplies a prior confidence >= 0.75 and does not ask for a re-check
 * via promptHint, it still runs Sonnet (the registry only routes here on escalation);
 * `needsSonnetEscalation` in types.ts is the routing predicate.
 */
export class AnthropicSonnetEscalationVisionProvider implements VisionProvider {
  readonly id = "anthropic_sonnet_escalation";
  readonly stage = "vision" as const;
  readonly displayName = "Claude Sonnet escalation vision";
  readonly costMicrosPerCall = 900;
  readonly live: boolean;
  private readonly deps: ProviderDeps;

  constructor(deps: ProviderDeps) {
    this.deps = deps;
    this.live = isLiveKey(deps.env, "ANTHROPIC_API_KEY");
  }

  async classify(request: VisionRequest): Promise<VisionResult> {
    ensureLive(this.live, this.id);
    if (request.priorConfidence !== undefined && request.priorConfidence >= 0.75 && request.imageBase64 === undefined && request.imageUrl === undefined) {
      throw new ProviderError(this.id, "escalation_not_needed", "Sonnet escalation requires an image or a below-threshold prior result");
    }
    const apiKey = keyOrThrow(this.deps.env, this.id, "ANTHROPIC_API_KEY");
    const content: Array<Record<string, unknown>> = [];
    if (request.imageBase64) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: request.imageBase64 } });
    else if (request.imageUrl) content.push({ type: "image", source: { type: "url", url: request.imageUrl } });
    content.push({ type: "text", text: visionPrompt(request) });
    const payload = await fetchJson(this.id, this.deps.fetch, "https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-zero-data-retention": "true",
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: ANTHROPIC_SONNET_MODEL, max_tokens: 1536, messages: [{ role: "user", content }] }),
    });
    return parseVisionJson(this.id, true, extractAnthropicContent(payload));
  }
}
