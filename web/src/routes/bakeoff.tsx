import { useCallback, useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AppChrome, SignInPanel } from "@/components/AppChrome";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { api } from "@/lib/client";

export const Route = createFileRoute("/bakeoff")({
  component: BakeoffPage,
});

const stages = [
  ["vision", "Vision"],
  ["visual_search", "Visual search"],
  ["price_feeds", "Price feeds"],
  ["fx_tax", "FX and tax"],
  ["checkout", "Checkout"],
  ["deep_links", "Deep links"],
] as const;

interface Provider {
  providerId: string;
  displayName: string;
  live: boolean;
  missingEnv: string[];
  runs: number;
  matchRatePpm: number | null;
  medianLatencyMs: number | null;
  costPer1kMicroUsd: number | null;
  failureRatePpm: number | null;
  priceAccuracyRatePpm: number | null;
  listPricePer1kDisplay: string;
}

interface Summary {
  stage: string;
  captureCount: number;
  leader: Provider | null;
  providers: Provider[];
  lastCapture: { title: string; agreed: number; total: number; priceWithinToleranceCount: number } | null;
  liveCount: number;
  offlineCount: number;
}

function pct(ppm: number | null, live: boolean): string {
  if (!live) return "Stand-in";
  if (ppm === null) return "No data yet";
  return `${(ppm / 10000).toFixed(1)}%`;
}

function moneyPerThousand(micro: number | null, live: boolean): string {
  if (!live) return "Stand-in";
  if (micro === null || micro === 0) return "Free";
  return `$${(micro / 1_000_000).toFixed(2)}`;
}

function BakeoffPage() {
  const { user, isLoading } = useAuth();
  const [stage, setStage] = useState<(typeof stages)[number][0]>("vision");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [replaying, setReplaying] = useState(false);
  const [replayStatus, setReplayStatus] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSummary(await api<Summary>(`/v1/bakeoff/summary?stage=${stage}`));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The bake-off could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [stage]);

  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  if (isLoading) return <AppChrome><p role="status">Opening PressBuy…</p></AppChrome>;
  if (!user) return <AppChrome><SignInPanel title="Bake-Off" intro="Sign in to compare every provider option." /></AppChrome>;

  return (
    <AppChrome>
      <h1 className="text-3xl font-bold tracking-tight">Bake-Off</h1>
      <div className="mt-4 flex gap-2 overflow-x-auto pb-1">
        {stages.map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={`shrink-0 rounded-full px-4 py-2 text-sm font-semibold ${stage === id ? "bg-foreground text-background" : "border border-border bg-card"}`}
            onClick={() => setStage(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {loading && !summary ? <p className="mt-6 text-sm text-muted-foreground">Loading the bake-off…</p> : null}
      {error ? (
        <div className="mt-4 rounded-[22px] border border-border bg-card p-5">
          <p className="text-sm text-destructive" role="alert">{error}</p>
          <Button type="button" variant="outline" className="mt-3 rounded-full" onClick={() => void load()}>Try again</Button>
        </div>
      ) : null}
      {summary ? (
        <div className="mt-5 space-y-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{summary.captureCount} captures scored</p>
            <div className="mt-2 flex flex-wrap gap-2 text-xs font-semibold">
              <span className="rounded-full border border-border bg-card px-3 py-1">{summary.liveCount} live</span>
              <span className="rounded-full border border-border bg-card px-3 py-1">{summary.offlineCount} offline stand-ins</span>
              {summary.leader ? <span className="rounded-full bg-primary/10 px-3 py-1 text-primary">Leader: {summary.leader.displayName}</span> : null}
            </div>
          </div>
          {summary.lastCapture ? (
            <div className="rounded-[22px] border border-border bg-card p-5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Last capture</p>
              <p className="mt-1 font-semibold">{summary.lastCapture.title}</p>
              <p className="text-sm text-muted-foreground">{summary.lastCapture.agreed} of {summary.lastCapture.total} providers agreed · {summary.lastCapture.priceWithinToleranceCount} within price tolerance</p>
            </div>
          ) : null}
          {summary.providers.length === 0 ? (
            <p className="rounded-[22px] border border-border bg-card p-5 text-sm text-muted-foreground">No providers have scored runs at this stage yet. Replay captures to record the first runs.</p>
          ) : null}
          {summary.providers.map((provider) => {
            const leader = summary.leader?.providerId === provider.providerId;
            return (
              <article key={provider.providerId} className={`rounded-[22px] border bg-card p-5 ${leader ? "border-primary" : "border-border"}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className={`font-bold ${leader ? "text-primary" : ""}`}>{provider.displayName}{leader ? " · LEADER" : ""}</h2>
                    <p className="text-xs text-muted-foreground">{provider.runs} runs</p>
                  </div>
                  <span className={`rounded-full px-2 py-1 text-[10px] font-bold tracking-wide ${provider.live ? "bg-foreground text-background" : "bg-warning/15 text-warning"}`}>
                    {provider.live ? "LIVE" : "OFFLINE STAND-IN"}
                  </span>
                </div>
                <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-3">
                  <div><dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Agreement</dt><dd>{pct(provider.matchRatePpm, provider.live)}</dd></div>
                  <div><dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Speed (median)</dt><dd>{provider.live ? (provider.medianLatencyMs === null ? "No data yet" : `${provider.medianLatencyMs} ms`) : "Stand-in"}</dd></div>
                  <div><dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Cost per 1,000 lookups</dt><dd>{moneyPerThousand(provider.costPer1kMicroUsd, provider.live)}</dd></div>
                  <div><dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Failure rate</dt><dd>{pct(provider.failureRatePpm, provider.live)}</dd></div>
                  <div><dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Landed-price accuracy</dt><dd>{pct(provider.priceAccuracyRatePpm, provider.live)}</dd></div>
                  <div><dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">List price</dt><dd>{provider.listPricePer1kDisplay || "—"}</dd></div>
                </dl>
                {!provider.live ? <p className="mt-3 text-xs text-muted-foreground">Offline stand-in. These rows are not a live score. Add the key to run the real provider.</p> : null}
                {provider.missingEnv.length > 0 ? <p className="mt-3 text-xs text-warning">Needs: {provider.missingEnv.join(", ")}</p> : null}
              </article>
            );
          })}
          <div className="rounded-[22px] border border-border bg-card p-5">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Replay captures</p>
            <p className="mt-2 text-sm text-muted-foreground">Re-runs recent captures through every provider at this stage and records fresh scores.</p>
            <Button
              type="button"
              variant="outline"
              className="mt-3 rounded-full"
              disabled={replaying}
              onClick={() => {
                setReplaying(true);
                void api<{ replayedCaptures: number; providerRunsRecorded: number }>("/v1/bakeoff/replay", { method: "POST", body: JSON.stringify({ limit: 20 }) })
                  .then(async (result) => {
                    setReplayStatus(`Replayed ${result.replayedCaptures} captures · ${result.providerRunsRecorded} provider runs recorded.`);
                    await load();
                  })
                  .catch((err: unknown) => setError(err instanceof Error ? err.message : "Replay failed."))
                  .finally(() => setReplaying(false));
              }}
            >
              {replaying ? "Replaying…" : "Replay captures"}
            </Button>
            {replayStatus ? <p className="mt-2 text-sm text-muted-foreground">{replayStatus}</p> : null}
          </div>
        </div>
      ) : null}
    </AppChrome>
  );
}
