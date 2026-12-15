import { cn } from "@/lib/utils";

export const surface = "rounded-[22px] bg-white shadow-[0_8px_24px_rgba(40,30,10,0.05)]";

export function SectionLabel({ children }: { children: React.ReactNode }) {
  return <p className="text-[11px] font-semibold tracking-[0.16em] text-muted-foreground">{children}</p>;
}

export function Thumb({
  src,
  title,
  className,
}: {
  src?: string | null;
  title: string;
  className?: string;
}) {
  if (src) {
    return <img src={src} alt="" className={cn("bg-[#f6f3ee] object-cover", className)} />;
  }
  const letter = title.trim().charAt(0).toUpperCase() || "•";
  return (
    <span className={cn("flex items-center justify-center bg-[#f3efe6] font-semibold text-foreground", className)}>
      {letter}
    </span>
  );
}

const MARKS = ["#1c1c1e", "#1d4ed8", "#b91c1c", "#0f766e", "#c2410c", "#6d28d9"];

export function VendorMark({ name }: { name: string }) {
  let hash = 0;
  for (const char of name) hash = (hash + char.charCodeAt(0)) % MARKS.length;
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("") || "•";
  return (
    <span
      className="flex size-10 shrink-0 items-center justify-center rounded-xl text-[11px] font-bold text-white"
      style={{ background: MARKS[hash] }}
      aria-hidden
    >
      {initials}
    </span>
  );
}

export function DeltaPill({ badge }: { badge: string }) {
  if (badge === "Selected") {
    return <span className="shrink-0 rounded-full bg-primary px-3 py-1 text-[13px] font-semibold text-white">Selected</span>;
  }
  if (badge.startsWith("-")) {
    return <span className="shrink-0 rounded-full bg-[#e7f6ee] px-3 py-1 text-[13px] font-semibold text-success">{badge}</span>;
  }
  if (badge === "Quarantined" || badge === "") return null;
  return <span className="shrink-0 rounded-full bg-[#f4efe6] px-3 py-1 text-[13px] font-semibold text-foreground">{badge}</span>;
}

export interface PickCandidate {
  id: string;
  index: number;
  title: string;
  goodsClassification: string;
  fromPriceDisplay: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
}

export function WhichOne({
  candidates,
  imageSrc,
  selectedId,
  onSelect,
  onPrice,
  onNone,
  busy,
  noneAmount,
}: {
  candidates: PickCandidate[];
  imageSrc: string | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onPrice: () => void;
  onNone: () => void;
  busy: boolean;
  noneAmount: string;
}) {
  const selected = candidates.find((item) => item.id === selectedId) ?? candidates[0];
  return (
    <div>
      <h2 id="which-one-title" className="text-[28px] font-bold tracking-tight">WHICH ONE?</h2>
      <p className="mt-0.5 text-[15px] text-muted-foreground">
        {candidates.length} {candidates.length === 1 ? "item" : "items"} found on screen
      </p>
      <div className="relative mt-4 overflow-hidden rounded-[20px] bg-[#d9d3c7]">
        {imageSrc ? (
          <img src={imageSrc} alt="The screenshot PressBuy scanned" className="aspect-[16/10] w-full object-cover" />
        ) : (
          <div className="aspect-[16/10] w-full bg-[radial-gradient(circle_at_30%_40%,#f7f1e6,transparent_55%),linear-gradient(160deg,#cfc6b8,#b7aea0)]" />
        )}
        {candidates.map((item) => {
          const active = item.id === selected?.id;
          const digital = item.goodsClassification === "digital_in_app_content";
          return (
            <button
              key={item.id}
              type="button"
              disabled={digital}
              aria-label={item.title}
              className="absolute"
              style={{
                left: `${item.x * 100}%`,
                top: `${item.y * 100}%`,
                width: `${item.width * 100}%`,
                height: `${item.height * 100}%`,
              }}
              onClick={() => onSelect(item.id)}
            >
              <span className={`absolute inset-0 ${active ? "border-primary" : "border-white"} border-2`} />
              <span className={`absolute -left-1 -top-3 flex size-6 items-center justify-center rounded-full text-xs font-bold shadow ${active ? "bg-primary text-white" : "bg-white text-foreground"}`}>
                {item.index + 1}
              </span>
              <span className="absolute bottom-1 left-1 right-1 truncate rounded-md bg-black/60 px-1.5 py-0.5 text-left text-[10px] font-semibold text-white">{item.title}</span>
            </button>
          );
        })}
      </div>
      <ul className="mt-3 space-y-2">
        {candidates.map((item) => {
          const active = item.id === selected?.id;
          const digital = item.goodsClassification === "digital_in_app_content";
          return (
            <li key={item.id}>
              <button
                type="button"
                disabled={digital || busy}
                onClick={() => onSelect(item.id)}
                className={`flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left ${active ? "bg-[#fff1ea] ring-1 ring-[#ffd8c8]" : "bg-white"} disabled:opacity-60`}
              >
                <Thumb title={item.title} className="size-11 rounded-xl text-sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{item.title}</span>
                  <span className="block truncate text-sm text-muted-foreground">
                    {digital ? "Digital content — not purchasable" : item.fromPriceDisplay ? `from ${item.fromPriceDisplay} landed` : "Landed price after you choose"}
                  </span>
                </span>
                <span className={`flex size-6 shrink-0 items-center justify-center rounded-full ${active ? "bg-primary text-white" : "border border-[#ddd6cb]"}`}>
                  {active ? "✓" : ""}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        disabled={busy || !selected || selected.goodsClassification === "digital_in_app_content"}
        onClick={onPrice}
        className="mt-4 h-12 w-full rounded-full bg-primary text-base font-semibold text-white disabled:opacity-60"
      >
        {busy ? "Pricing…" : `Price item ${selected ? selected.index + 1 : 1}`}
      </button>
      <button type="button" disabled={busy} onClick={onNone} className="mt-3 w-full py-1 text-center text-[15px] font-semibold">
        None of these · {noneAmount} charged
      </button>
    </div>
  );
}
