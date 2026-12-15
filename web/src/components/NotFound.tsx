import { Link } from "@tanstack/react-router";

export function NotFound() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="px-6 text-center">
        <p className="text-[15px] font-semibold">PressBuy</p>
        <h1 className="mt-1 text-4xl font-bold">Page not found</h1>
        <p className="mb-4 mt-2 text-muted-foreground">That screen is not part of PressBuy.</p>
        <Link to="/" className="text-primary underline hover:text-primary/90">
          Return to Home
        </Link>
      </div>
    </div>
  );
}
