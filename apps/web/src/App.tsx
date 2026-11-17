import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useAuth } from "./lib/auth";
import { Login } from "./routes/Login";
import { Chat } from "./routes/Chat";
import { Sources } from "./routes/Sources";

/**
 * Two routing decisions: signed in or not, and chat or sources.
 *
 * Still not a router library. `/sources` needs a real URL — it is the page a
 * reader is sent to in order to check what the answers rest on, so it has to
 * be linkable and survive a refresh — but that is one path and `history`
 * already does it. The server serves `index.html` for any non-API path (see
 * `apps/server/src/web.ts`), so a deep link lands here rather than 404ing.
 *
 * The moment a *conversation* needs its own URL, this stops being enough and
 * the dependency already in package.json earns its place.
 */

function usePath(): [string, (to: string) => void] {
  const [path, setPath] = useState(() => window.location.pathname);

  useEffect(() => {
    // Back and forward must work. Without this the browser changes the URL and
    // the view stays put, which is worse than having no routing at all.
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const go = (to: string) => {
    if (to === window.location.pathname) return;
    window.history.pushState(null, "", to);
    setPath(to);
  };

  return [path, go];
}

export function App() {
  const { user, loading } = useAuth();
  const [path, go] = usePath();

  // Sources is readable signed out, on purpose — see routes/Sources.tsx. It is
  // checked before the auth gate so a shared link works for someone who has
  // never signed in.
  if (path === "/sources") return <Sources onBack={() => go("/")} />;

  // Holding the frame until the session resolves avoids flashing the login
  // form at someone who is already signed in.
  if (loading) {
    return (
      <div className="grid min-h-dvh place-items-center bg-ground">
        <Loader2 className="size-5 animate-spin text-ink-faint" aria-label="Loading" />
      </div>
    );
  }

  return user ? <Chat onOpenSources={() => go("/sources")} /> : <Login />;
}
