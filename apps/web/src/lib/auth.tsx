/**
 * Session state.
 *
 * The session itself lives in an httpOnly cookie the client cannot read, so
 * this holds only what the server told us about the current user. Signing in
 * and out are server round-trips; nothing here grants access on its own.
 */

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, ApiError, type User } from "./api";

interface AuthState {
  user: User | null;
  /** True until the first `me()` resolves. Rendering a login form before then
   *  flashes it at users who are already signed in. */
  loading: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api
      .me()
      .then(({ user }) => setUser(user))
      // A 401 here is the normal signed-out state, not a failure worth
      // surfacing. Anything else is also non-fatal: the app renders the login
      // form and the real error appears when they try to sign in.
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    const { user } = await api.login(email, password);
    setUser(user);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api.logout();
    } catch (error) {
      // Clear locally even if the round-trip failed. A user who clicked sign
      // out must not be left looking signed in.
      if (!(error instanceof ApiError)) throw error;
    }
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, signIn, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside AuthProvider");
  return context;
}
