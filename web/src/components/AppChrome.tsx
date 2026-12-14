import { Link } from "@tanstack/react-router";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";

const links = [
  { to: "/", label: "Orders" },
  { to: "/bakeoff", label: "Bake-Off" },
  { to: "/setup", label: "Setup" },
  { to: "/pay", label: "Pay" },
] as const;

export function AppChrome({ children }: { children: React.ReactNode }) {
  const { user, signOut } = useAuth();
  return (
    <div className="mx-auto w-full max-w-5xl px-4 pb-10 sm:px-6">
      <header className="sticky top-0 z-20 -mx-4 border-b border-border/70 bg-background/95 px-4 py-4 backdrop-blur sm:-mx-6 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">PressBuy</p>
            <p className="hidden text-lg font-bold tracking-tight sm:block">Customs docket</p>
          </div>
          {user ? (
            <div className="flex items-center gap-3">
              <p className="max-w-[180px] truncate text-sm text-muted-foreground">{user.email}</p>
              <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={() => signOut()}>
                Sign out
              </Button>
            </div>
          ) : null}
        </div>
        <nav aria-label="PressBuy" className="mt-3 flex gap-2 overflow-x-auto pb-1">
        {links.map((link) => (
          <Link
            key={link.to}
            to={link.to}
            activeOptions={{ exact: link.to === "/" }}
            activeProps={{ className: "rounded-full border border-foreground bg-foreground px-4 py-2 text-sm font-semibold text-background" }}
            inactiveProps={{ className: "rounded-full border border-border bg-card px-4 py-2 text-sm font-semibold" }}
          >
            {link.label}
          </Link>
        ))}
        </nav>
      </header>
      <main className="mt-6">{children}</main>
      <footer className="mt-10 border-t border-dashed border-border pt-5 text-sm text-muted-foreground">
        <Link to="/terms" className="font-medium underline underline-offset-4">Terms</Link>
        {" · "}
        <Link to="/privacy" className="font-medium underline underline-offset-4">Privacy</Link>
      </footer>
    </div>
  );
}

export function SignInPanel({ title, intro }: { title: string; intro: string }) {
  const { signIn, signInLocally, isSigningIn, error, clearError } = useAuth();
  const local = typeof window !== "undefined" && (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
  return (
    <div className="rounded-[22px] border border-border bg-card px-5 py-6 sm:px-7">
      <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>
      <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted-foreground">{intro}</p>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row">
        {local ? (
          <Button
            type="button"
            className="h-12 rounded-full bg-foreground px-6 text-background"
            disabled={isSigningIn}
            onClick={() => {
              clearError();
              void signInLocally();
            }}
          >
            {isSigningIn ? "Signing in…" : "Continue locally"}
          </Button>
        ) : null}
        <Button type="button" variant="outline" className="h-12 rounded-full bg-card px-6" disabled={isSigningIn} onClick={() => { clearError(); void signIn("apple"); }}>
          Continue with Apple
        </Button>
        <Button type="button" variant="outline" className="h-12 rounded-full bg-card px-6" disabled={isSigningIn} onClick={() => { clearError(); void signIn("google"); }}>
          Continue with Google
        </Button>
      </div>
      {error ? <p className="mt-4 text-sm text-destructive" role="alert">{error}</p> : null}
    </div>
  );
}
