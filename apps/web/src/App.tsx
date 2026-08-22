import { Loader2 } from "lucide-react";
import { useAuth } from "./lib/auth";
import { Login } from "./routes/Login";
import { Chat } from "./routes/Chat";

/**
 * The only routing decision this app makes: signed in or not.
 *
 * A router would add a dependency to express one branch. Conversations are
 * selected in place rather than by URL — worth revisiting when a conversation
 * needs to be linkable, which is the point a router earns its place.
 */
export function App() {
  const { user, loading } = useAuth();

  // Holding the frame until the session resolves avoids flashing the login
  // form at someone who is already signed in.
  if (loading) {
    return (
      <div className="grid min-h-dvh place-items-center bg-ground">
        <Loader2 className="size-5 animate-spin text-ink-faint" aria-label="Loading" />
      </div>
    );
  }

  return user ? <Chat /> : <Login />;
}
