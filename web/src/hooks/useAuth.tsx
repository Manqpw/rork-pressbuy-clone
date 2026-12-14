import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

const AUTH_URL = (import.meta.env.EXPO_PUBLIC_RORK_AUTH_URL as string | undefined) ?? "";
const APP_KEY = (import.meta.env.EXPO_PUBLIC_RORK_APP_KEY as string | undefined) ?? "";

const ACCESS_TOKEN_KEY = "rork:access_token";
const REFRESH_TOKEN_KEY = "rork:refresh_token";
const CODE_VERIFIER_KEY = "rork:pkce_verifier";
const EXPIRY_MARGIN_MS = 60_000;
const REFRESH_RETRY_MS = 30_000;
const REFRESH_TIMEOUT_MS = 15_000;

export interface User {
  id: string;
  email: string;
  name?: string;
  picture?: string;
}

function generateCodeVerifier(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function generateCodeChallenge(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function userFromToken(token: string, allowExpired = false): User | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3 || parts[1] === undefined) return null;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(base64)) as { sub?: unknown; email?: unknown; name?: unknown; picture?: unknown; exp?: unknown };
    if (!allowExpired && typeof payload.exp === "number" && payload.exp * 1000 < Date.now() + EXPIRY_MARGIN_MS) return null;
    if (typeof payload.sub !== "string") return null;
    return {
      id: payload.sub,
      email: typeof payload.email === "string" ? payload.email : "",
      name: typeof payload.name === "string" ? payload.name : undefined,
      picture: typeof payload.picture === "string" ? payload.picture : undefined,
    };
  } catch {
    return null;
  }
}

let showUser: (user: User | null) => void = () => {};
let refreshInFlight: Promise<string | null> | null = null;
let retryRefreshAfter = 0;

export async function getAccessToken(rejected?: string): Promise<string | null> {
  if (typeof window === "undefined") return null;
  const accessToken = localStorage.getItem(ACCESS_TOKEN_KEY);
  if (accessToken?.startsWith("local.") && accessToken !== rejected) return accessToken;
  const usable = accessToken && accessToken !== rejected && userFromToken(accessToken);
  const token = usable ? accessToken : await refreshToken();
  if (token && rejected && userFromToken(token)?.id !== userFromToken(rejected, true)?.id) return null;
  return token;
}

function refreshToken(): Promise<string | null> {
  refreshInFlight ??= requestRefresh().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

async function requestRefresh(): Promise<string | null> {
  const stored = localStorage.getItem(REFRESH_TOKEN_KEY);
  if (!stored) {
    showUser(null);
    return null;
  }
  if (Date.now() < retryRefreshAfter) return null;
  const response = await fetch(`${AUTH_URL}/oauth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_key: APP_KEY, refresh_token: stored }),
    signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
  }).catch(() => null);
  const body: unknown = response?.ok ? await response.json().catch(() => null) : null;
  if (localStorage.getItem(REFRESH_TOKEN_KEY) !== stored) return null;
  if (response?.status === 401) {
    signOut();
    return null;
  }
  const access_token =
    typeof body === "object" && body !== null && "access_token" in body && typeof body.access_token === "string"
      ? body.access_token
      : null;
  if (access_token === null) {
    retryRefreshAfter = Date.now() + REFRESH_RETRY_MS;
    const staleToken = localStorage.getItem(ACCESS_TOKEN_KEY);
    if (staleToken) showUser(userFromToken(staleToken, true));
    return null;
  }
  localStorage.setItem(ACCESS_TOKEN_KEY, access_token);
  showUser(userFromToken(access_token));
  return access_token;
}

export function signOut(): void {
  const stored = localStorage.getItem(REFRESH_TOKEN_KEY);
  if (stored?.startsWith("local.")) {
    localStorage.removeItem(ACCESS_TOKEN_KEY);
    localStorage.removeItem(REFRESH_TOKEN_KEY);
    localStorage.removeItem(CODE_VERIFIER_KEY);
    showUser(null);
    return;
  }
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
  localStorage.removeItem(CODE_VERIFIER_KEY);
  showUser(null);
  if (stored) {
    fetch(`${AUTH_URL}/oauth/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app_key: APP_KEY, refresh_token: stored }),
      keepalive: true,
    }).catch(() => {});
  }
}

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  isSigningIn: boolean;
  error: string | null;
  signIn: (provider: "google" | "apple") => Promise<void>;
  signInLocally: (email?: string, name?: string) => Promise<void>;
  signOut: () => void;
  clearError: () => void;
  exchangeCode: (code: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const messageListenerRef = useRef<((event: MessageEvent) => void) | null>(null);
  const clearError = useCallback(() => setError(null), []);

  useEffect(() => {
    showUser = setUser;
    void (async () => {
      try {
        const accessToken = localStorage.getItem(ACCESS_TOKEN_KEY);
        if (accessToken?.startsWith("local.")) {
          try {
            const payload = JSON.parse(atob(accessToken.slice("local.".length).replace(/-/g, "+").replace(/_/g, "/"))) as { sub?: string; email?: string; name?: string };
            if (payload.sub) setUser({ id: payload.sub, email: payload.email ?? "", name: payload.name });
          } catch {
            setUser(null);
          }
        } else {
          const current = accessToken ? userFromToken(accessToken) : null;
          if (current) setUser(current);
          else await refreshToken();
        }
      } finally {
        setIsLoading(false);
      }
    })();
    return () => {
      showUser = () => {};
    };
  }, []);

  useEffect(
    () => () => {
      if (messageListenerRef.current) {
        window.removeEventListener("message", messageListenerRef.current);
        messageListenerRef.current = null;
      }
    },
    [],
  );

  const exchangeCode = useCallback(async (code: string) => {
    const verifier = localStorage.getItem(CODE_VERIFIER_KEY);
    if (!verifier) {
      setError("Missing sign-in verifier — please sign in again.");
      return;
    }
    localStorage.removeItem(CODE_VERIFIER_KEY);
    const response = await fetch(`${AUTH_URL}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app_key: APP_KEY, code, code_verifier: verifier }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: unknown };
      setError(typeof body.error === "string" ? body.error : `Sign in failed (${response.status})`);
      return;
    }
    const data = (await response.json()) as { access_token: string; refresh_token: string; user: User };
    localStorage.setItem(ACCESS_TOKEN_KEY, data.access_token);
    localStorage.setItem(REFRESH_TOKEN_KEY, data.refresh_token);
    setUser(data.user);
  }, []);

  const signInLocally = useCallback(async (email = "guest@pressbuy.local", name = "PressBuy guest") => {
    setIsSigningIn(true);
    setError(null);
    try {
      const { BACKEND_URL } = await import("@/lib/backend");
      const response = await fetch(`${BACKEND_URL}/v1/auth/local`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, name }),
      });
      if (!response.ok) {
        setError("Local sign-in failed. Check that the PressBuy API is running.");
        return;
      }
      const data = (await response.json()) as { access_token: string; user: User };
      localStorage.setItem(ACCESS_TOKEN_KEY, data.access_token);
      localStorage.setItem(REFRESH_TOKEN_KEY, data.access_token);
      setUser(data.user);
    } catch {
      setError("Local sign-in failed. Check that the PressBuy API is running.");
    } finally {
      setIsSigningIn(false);
    }
  }, []);

  const signIn = useCallback(
    async (provider: "google" | "apple") => {
      setIsSigningIn(true);
      setError(null);
      try {
        const verifier = generateCodeVerifier();
        const challenge = await generateCodeChallenge(verifier);
        localStorage.setItem(CODE_VERIFIER_KEY, verifier);
        const isPreview = window.parent !== window;
        const response = await fetch(`${AUTH_URL}/oauth/initiate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            app_key: APP_KEY,
            provider,
            code_challenge: challenge,
            target: "web",
            env: isPreview ? "preview" : "production",
            app_path: "web",
          }),
        });
        if (!response.ok) {
          localStorage.removeItem(CODE_VERIFIER_KEY);
          const errorBody = (await response.json().catch(() => ({}))) as { error?: unknown };
          setError(typeof errorBody.error === "string" ? errorBody.error : `Sign in failed (${response.status})`);
          return;
        }
        const { auth_url } = (await response.json()) as { auth_url: string };
        if (isPreview) {
          const popup = window.open(auth_url, "_blank", "width=500,height=650");
          if (!popup) {
            setError("Popup blocked — please allow popups for this site.");
            localStorage.removeItem(CODE_VERIFIER_KEY);
            return;
          }
          const authOrigin = new URL(AUTH_URL).origin;
          await new Promise<void>((resolve) => {
            const onMessage = async (event: MessageEvent) => {
              if (event.origin !== authOrigin || event.source !== popup) return;
              const data = event.data as { type?: unknown; code?: unknown } | null;
              if (data?.type !== "rork_auth_callback") return;
              window.removeEventListener("message", onMessage);
              messageListenerRef.current = null;
              clearInterval(pollTimer);
              if (typeof data.code === "string") await exchangeCode(data.code);
              resolve();
            };
            messageListenerRef.current = onMessage;
            window.addEventListener("message", onMessage);
            const pollTimer = setInterval(() => {
              if (popup.closed) {
                clearInterval(pollTimer);
                window.removeEventListener("message", onMessage);
                messageListenerRef.current = null;
                localStorage.removeItem(CODE_VERIFIER_KEY);
                resolve();
              }
            }, 500);
          });
        } else {
          window.location.href = auth_url;
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Sign in failed");
        localStorage.removeItem(CODE_VERIFIER_KEY);
      } finally {
        setIsSigningIn(false);
      }
    },
    [exchangeCode],
  );

  return (
    <AuthContext.Provider value={{ user, isLoading, isSigningIn, error, signIn, signInLocally, signOut, clearError, exchangeCode }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within AuthProvider");
  return context;
}
