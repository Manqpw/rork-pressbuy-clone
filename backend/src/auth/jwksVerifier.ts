/**
 * Bearer JWT verification for Rork Auth (always) and Stytch (only when a
 * Stytch project id is configured). RS256/ES256 only: `alg: none` and HS*
 * tokens are rejected before verification. Any failure returns null; this
 * module never throws to its caller.
 */
import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify } from "jose";
import type { LocalJWKSet, RemoteJWKSet } from "jose";
import type { Clock } from "../types/ports";

export type VerifiedIdentity = {
  readonly userId: string;
  readonly issuer: "rork" | "stytch";
  readonly email: string | null;
};

/** A JWKS key resolver as produced by createRemoteJWKSet / createLocalJWKSet. */
export type JwksResolver = RemoteJWKSet | LocalJWKSet;

export interface JwtVerifierOptions {
  readonly projectId: string;
  readonly stytchProjectId?: string;
  /** Injectable JWKS source (tests use locally generated keys). One resolver serves both issuers when it ignores the URL. */
  readonly jwksResolver?: JwksResolver | ((jwksUrl: string) => JwksResolver);
  readonly clock?: Clock;
}

export interface JwtVerifier {
  verify(authorizationHeader: string | null | undefined): Promise<VerifiedIdentity | null>;
}

const RORK_JWKS_URL = "https://api.rork.com/.well-known/jwks.json";
const ALLOWED_ALGORITHMS: readonly string[] = ["RS256", "ES256"];

function bearerToken(header: string | null | undefined): string | null {
  if (header === null || header === undefined) return null;
  const trimmed = header.trim();
  if (trimmed === "") return null;
  const match = /^Bearer\s+(.+)$/i.exec(trimmed);
  if (match === null || match[1] === undefined) return null;
  const token = match[1].trim();
  return token === "" ? null : token;
}

function stytchJwksUrl(stytchProjectId: string): string {
  const host = stytchProjectId.startsWith("project-test-")
    ? "https://test.stytch.com"
    : "https://api.stytch.com";
  return `${host}/v1/sessions/jwks/${stytchProjectId}`;
}

export function createJwtVerifier(options: JwtVerifierOptions): JwtVerifier {
  const remoteCache = new Map<string, JwksResolver>();
  const remoteFor = (url: string): JwksResolver => {
    if (options.jwksResolver !== undefined) {
      return typeof options.jwksResolver === "function"
        ? (options.jwksResolver as (jwksUrl: string) => JwksResolver)(url)
        : options.jwksResolver;
    }
    const cached = remoteCache.get(url);
    if (cached !== undefined) return cached;
    const created = createRemoteJWKSet(new URL(url));
    remoteCache.set(url, created);
    return created;
  };

  const currentDate = (): Date | undefined =>
    options.clock !== undefined ? new Date(options.clock.nowMs()) : undefined;

  const tryIssuer = async (
    token: string,
    jwksUrl: string,
    issuers: readonly string[],
    audiences: readonly string[],
    issuerKind: "rork" | "stytch",
  ): Promise<VerifiedIdentity | null> => {
    try {
      const date = currentDate();
      const verified = await jwtVerify(token, remoteFor(jwksUrl), {
        algorithms: [...ALLOWED_ALGORITHMS],
        audience: [...audiences],
        issuer: [...issuers],
        ...(date !== undefined ? { currentDate: date } : {}),
      });
      const sub = verified.payload.sub;
      if (typeof sub !== "string" || sub === "") return null;
      const emailRaw = verified.payload["email"];
      return {
        userId: sub,
        issuer: issuerKind,
        email: typeof emailRaw === "string" && emailRaw !== "" ? emailRaw : null,
      };
    } catch {
      return null;
    }
  };

  return {
    async verify(authorizationHeader) {
      try {
        const token = bearerToken(authorizationHeader);
        if (token === null) return null;
        let alg: string | undefined;
        try {
          alg = decodeProtectedHeader(token).alg;
        } catch {
          return null;
        }
        if (alg === undefined || !ALLOWED_ALGORITHMS.includes(alg)) return null;

        const rorkIssuers = [
          `https://api.rork.com/oauth/issuers/${options.projectId}`,
          "https://api.rork.com",
        ];
        const rork = await tryIssuer(token, RORK_JWKS_URL, rorkIssuers, [options.projectId], "rork");
        if (rork !== null) return rork;

        const stytchProjectId = options.stytchProjectId;
        if (stytchProjectId !== undefined && stytchProjectId !== "") {
          const stytch = await tryIssuer(
            token,
            stytchJwksUrl(stytchProjectId),
            [`stytch.com/${stytchProjectId}`],
            [options.projectId],
            "stytch",
          );
          if (stytch !== null) return stytch;
        }
        return null;
      } catch {
        return null;
      }
    },
  };
}
