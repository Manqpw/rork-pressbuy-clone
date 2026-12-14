import { ensureLive, fetchJson, keyOrThrow } from "../helpers";
import type { ProviderDeps, VisionProvider, VisionRequest, VisionResult } from "../types";
import { assertUnderTokenGuard, extractAnthropicContent, parseVisionJson, visionPrompt } from "./visionShared";

export const ANTHROPIC_HAIKU_5_5_MODEL = "claude-haiku-5-5";
export const ANTHROPIC_HAIKU_5_5_GATEWAY_MODEL = "anthropic/claude-haiku-5.5";

export class AnthropicHaiku55VisionProvider implements VisionProvider {
  readonly id = "anthropic_haiku_5_5";
  readonly stage = "vision" as const;
  readonly displayName = "Claude Haiku 5.5 vision";
  readonly costMicrosPerCall = 120;
  readonly live: boolean;
  private readonly deps: ProviderDeps;

  constructor(deps: ProviderDeps) {
    this.deps = deps;
    this.live = keyOrThrowSafe(deps);
  }

  async classify(request: VisionRequest): Promise<VisionResult> {
    ensureLive(this.live, this.id);
    assertUnderTokenGuard(request.imageBase64);
    const apiKey = keyOrThrow(this.deps.env, this.id, "ANTHROPIC_API_KEY");
    const content: Array<Record<string, unknown>> = [];
    if (request.imageBase64) {
      content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: request.imageBase64 } });
    } else if (request.imageUrl) {
      content.push({ type: "image", source: { type: "url", url: request.imageUrl } });
    }
    content.push({ type: "text", text: visionPrompt(request) });
    const payload = await fetchJson(this.id, this.deps.fetch, "https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        // Zero-data-retention request markers (SPEC S3).
        "anthropic-zero-data-retention": "true",
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: ANTHROPIC_HAIKU_5_5_MODEL, max_tokens: 1024, messages: [{ role: "user", content }] }),
    });
    return parseVisionJson(this.id, true, extractAnthropicContent(payload));
  }
}

function keyOrThrowSafe(deps: ProviderDeps): boolean {
  return deps.env["ANTHROPIC_API_KEY"] !== undefined && (deps.env["ANTHROPIC_API_KEY"] ?? "").trim().length > 0;
}
