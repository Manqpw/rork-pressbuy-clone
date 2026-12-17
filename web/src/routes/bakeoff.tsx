import { useCallback, useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { AlertCircle, ChevronRight } from "lucide-react";
import { AppChrome, SignInPanel } from "@/components/AppChrome";
import { SectionLabel, Thumb, surface } from "@/components/press";
import { useAuth } from "@/hooks/useAuth";
import { api } from "@/lib/client";

export const Route = createFileRoute("/bakeoff")({
  component: BakeoffPage,
});

const stages = [
  ["vision", "Vision"],
  ["visual_search", "Visual search"],
  ["price_feeds", "Price feeds"],
  ["fx_tax", "FX & tax"],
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
  failureRatePpm: number | null;
  listPricePer1kDisplay: string;
}

interface Summary {
  stage: string;
  captureCount: number;
  leader: Provider | null;
  providers: Provider[];
  lastCapture: { title: string; agreed: number; total: number; productImageURL: string | null; thumbnailFilename: string } | null;
  liveCount: number;
  offlineCount: number;
}

function score(ppm: number | null): string {
  if (ppm === null) return "—";
  return `${Math.round(ppm / 10000)}%`;
}

function lastCaptureTitle(title: string): string {
  if (!/^Offline match for\s+/i.test(title)) return title;
  const stripped = title.replace(/^Offline match for\s+/i, "");
  return stripped.split(/\s+and\s+/i)[0] ?? stripped;
}

function shortName(name: string): string {
  const known: Record<string, string> = {
    "SearchApi.io Google Lens": "SearchApi Lens",
    "Vector synonyms hybrid (Qdrant / Turbopuffer)": "Vector synonyms",
    "Channel3 licensed image search": "Channel3",
    "SerpApi enterprise Google Lens": "SerpApi Image",
    "Serpent Google Lens + CrawlerData all-sellers": "Serpent + CrawlerData",
    "Bright Data Lens (SERP request)": "Bright Data Lens",
    "eBay Browse image search": "eBay Browse",
  };
  return known[name] ?? name;
}

function latency(ms: number | null): string {
  if (ms === null) return "—";
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)} s`;
  return `${ms} ms`;
}

function BakeoffPage() {
  const { user, isLoading } = useAuth();
  const [stage, setStage] = useState<(typeof stages)[number][0]>("visual_search");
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

  if (isLoading) return <AppChrome title="Bake-Off"><p role="status">Opening PressBuy…</p></AppChrome>;
  if (!user) return <AppChrome tabs={false}><SignInPanel title="Bake-Off" intro="Sign in to compare every provider option." /></AppChrome>;

  const leader = summary?.leader ?? null;
  const leaderScore = leader ? score(leader.matchRatePpm) : "—";
  const leaderSentence = !leader
    ? "Replay captures to score this stage."
    : !leader.live
      ? `${shortName(leader.displayName)} leads the stand-in scores`
      : (leader.matchRatePpm ?? 0) >= 800_000
        ? `${shortName(leader.displayName)} found the exact product`
        : `${shortName(leader.displayName)} leads on agreement`;
  const maxPpm = Math.max(1, ...(summary?.providers.map((provider) => provider.matchRatePpm ?? 0) ?? [1]));

  return (
    <AppChrome title="Bake-Off">
      <div className="flex flex-wrap gap-1 rounded-[22px] bg-[#eceae4] p-1" role="tablist" aria-label="Bake-off stage">
        {stages.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={stage === id}
            className={`shrink-0 rounded-full px-3 py-1.5 text-sm font-semibold ${stage === id ? "bg-white shadow-sm" : "text-[#6f6a62]"}`}
            onClick={() => setStage(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {loading && !summary ? <p className="mt-6 text-sm text-muted-foreground">Loading the bake-off…</p> : null}
      {error ? (
        <div className={`mt-4 p-4 ${surface}`}>
          <p className="text-sm text-destructive" role="alert">{error}</p>
          <button type="button" className="mt-3 rounded-full bg-[#eceae4] px-4 py-2 text-sm font-semibold" onClick={() => void load()}>Try again</button>
        </div>
      ) : null}
      {summary ? (
        <div className="mt-5">
          <SectionLabel>LEADER · {summary.captureCount} CAPTURES</SectionLabel>
          <p className="mt-1 text-[64px] font-bold leading-none tracking-tight">{leaderScore}</p>
          <p className="mt-1 text-[17px] text-muted-foreground">{leaderSentence}</p>

          <ul className={`mt-4 divide-y divide-[#f3efe8] px-4 ${surface}`}>
            {summary.providers.length === 0 ? <li className="py-4 text-sm text-muted-foreground">No providers are registered for this stage.</li> : null}
            {summary.providers.map((provider) => {
              const leading = leader?.providerId === provider.providerId;
              const width = provider.matchRatePpm !== null && provider.runs > 0 ? Math.max(8, Math.round((provider.matchRatePpm / maxPpm) * 100)) : 0;
              return (
                <li key={provider.providerId} className="flex items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{shortName(provider.displayName)}</p>
                    <p className="text-sm text-muted-foreground">
                      {provider.matchRatePpm === null ? "No runs yet" : `${score(provider.matchRatePpm)} · ${latency(provider.medianLatencyMs)}`}
                    </p>
                  </div>
                  <div className="h-2.5 w-24 shrink-0 overflow-hidden rounded-full bg-[#eceae4]">
                    {width > 0 ? <div className={`h-full rounded-full ${leading ? "bg-primary" : "bg-foreground"}`} style={{ width: `${width}%` }} /> : null}
                  </div>
                </li>
              );
            })}
          </ul>

          {summary.lastCapture ? (
            <div className="mt-5">
              <SectionLabel>LAST CAPTURE</SectionLabel>
              <div className={`mt-2 flex items-center gap-3 p-3 ${surface}`}>
                <Thumb src={summary.lastCapture.productImageURL} title={summary.lastCapture.title} className="size-12 rounded-xl" />
                <div className="min-w-0">
                  <p className="truncate font-semibold">{lastCaptureTitle(summary.lastCapture.title)}</p>
                  <p className="text-sm text-muted-foreground">
                    {summary.lastCapture.agreed} of {summary.lastCapture.total} {summary.offlineCount === 0 ? "agreed on the product" : "agreed, including offline stand-ins"}
                  </p>
                </div>
              </div>
            </div>
          ) : null}

          {summary.offlineCount > 0 ? (
            <Link to="/setup" className="mt-3 flex items-center gap-3 rounded-[22px] bg-[#fff6ea] px-4 py-3">
              <AlertCircle className="size-5 shrink-0 text-[#c47b12]" />
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{summary.liveCount} live · {summary.offlineCount} on offline stand-ins</span>
                <span className="block text-sm text-muted-foreground">Add keys in Setup to score them</span>
              </span>
              <ChevronRight className="size-4 text-[#c47b12]" />
            </Link>
          ) : null}

          <button
            type="button"
            disabled={replaying}
            className="mt-4 h-12 w-full rounded-full border border-[#ddd6cb] bg-white text-[15px] font-semibold disabled:opacity-60"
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
            {replaying ? "Replaying…" : "Replay last 20 captures on every provider"}
          </button>
          {replayStatus ? <p className="mt-2 text-center text-sm text-muted-foreground">{replayStatus}</p> : null}
        </div>
      ) : null}
    </AppChrome>
  );
}
