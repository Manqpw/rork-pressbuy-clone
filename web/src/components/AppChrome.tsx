import { Link } from "@tanstack/react-router";
import { Settings, ShoppingBag, Trophy } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";

const tabs = [
  { to: "/", label: "Orders", icon: ShoppingBag },
  { to: "/bakeoff", label: "Bake-Off", icon: Trophy },
  { to: "/setup", label: "Setup", icon: Settings },
] as const;

export function AppChrome({
  children,
  title,
  accessory,
  tabs: showTabs = true,
}: {
  children: React.ReactNode;
  title?: string;
  accessory?: React.ReactNode;
  tabs?: boolean;
}) {
  const { user } = useAuth();
  const tabsOn = showTabs && !!user;
  return (
    <div className={`mx-auto min-h-dvh w-full max-w-[440px] px-4 ${tabsOn ? "pb-28" : "pb-8"}`}>
      {title ? (
        <header className="flex items-start justify-between gap-3 pt-4">
          <div>
            <p className="text-[15px] font-semibold tracking-tight">PressBuy</p>
            <h1 className="text-[34px] font-bold leading-none tracking-tight">{title}</h1>
          </div>
          {accessory ? <div className="pt-1">{accessory}</div> : null}
        </header>
      ) : null}
      <main className={title ? "mt-4" : ""}>{children}</main>
      {tabsOn ? <TabBar /> : null}
    </div>
  );
}

function TabBar() {
  return (
    <nav
      aria-label="PressBuy"
      className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-1/2 z-30 flex w-[min(100%-2rem,408px)] -translate-x-1/2 items-center justify-around rounded-full bg-white/95 px-2 py-2 shadow-[0_10px_30px_rgba(40,30,10,0.12)] backdrop-blur"
    >
      {tabs.map((tab) => {
        const Icon = tab.icon;
        return (
          <Link
            key={tab.to}
            to={tab.to}
            activeOptions={{ exact: tab.to === "/" }}
            activeProps={{ className: "flex flex-1 flex-col items-center gap-0.5 py-1 text-[11px] font-semibold text-primary" }}
            inactiveProps={{ className: "flex flex-1 flex-col items-center gap-0.5 py-1 text-[11px] font-semibold text-[#9a958c]" }}
          >
            <Icon className="size-5" strokeWidth={2.25} />
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}

export function SignInPanel({ title, intro }: { title: string; intro: string }) {
  const { signIn, signInLocally, isSigningIn, error, clearError } = useAuth();
  const local = typeof window !== "undefined" && (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
  return (
    <div className="pt-8">
      <p className="text-[15px] font-semibold tracking-tight">PressBuy</p>
      <h1 className="text-[34px] font-bold leading-none tracking-tight">{title}</h1>
      <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground">{intro}</p>
      <div className="mt-6 flex flex-col gap-3">
        {local ? (
          <Button
            type="button"
            className="h-12 rounded-full bg-primary text-base text-primary-foreground hover:bg-primary/90"
            disabled={isSigningIn}
            onClick={() => {
              clearError();
              void signInLocally();
            }}
          >
            {isSigningIn ? "Signing in…" : "Continue locally"}
          </Button>
        ) : null}
        <Button type="button" variant="outline" className="h-12 rounded-full bg-white px-6" disabled={isSigningIn} onClick={() => { clearError(); void signIn("apple"); }}>
          Continue with Apple
        </Button>
        <Button type="button" variant="outline" className="h-12 rounded-full bg-white px-6" disabled={isSigningIn} onClick={() => { clearError(); void signIn("google"); }}>
          Continue with Google
        </Button>
      </div>
      {error ? <p className="mt-4 text-sm text-destructive" role="alert">{error}</p> : null}
    </div>
  );
}
