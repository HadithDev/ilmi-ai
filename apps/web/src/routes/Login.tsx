import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { cn, Mark } from "@ilmi/ui";
import { useAuth } from "../lib/auth";
import { ApiError } from "../lib/api";

/**
 * Sign in.
 *
 * A single centred panel on the same dark ground as the app. No illustration,
 * no marketing copy — someone arriving here wants to get in, and the product's
 * argument is made on the public site rather than on its login form.
 */
export function Login() {
  const { signIn } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await signIn(email, password);
    } catch (caught) {
      // The server deliberately returns one message for a wrong email and a
      // wrong password. Repeat it as given rather than guessing which failed.
      setError(
        caught instanceof ApiError ? caught.message : "Could not reach the server. Is it running?",
      );
      setBusy(false);
    }
  }

  return (
    <div className="opening-light flex min-h-dvh items-center justify-center bg-ground px-6">
      <div className="w-full max-w-sm">
        <div className="rise mb-10 flex flex-col items-center gap-3 text-accent">
          <Mark size={28} />
          <span className="font-reading text-2xl tracking-tight text-ink">Ilmi</span>
          <p className="text-center text-sm text-ink-faint">
            Answers from verified ahadith, with every claim cited.
          </p>
        </div>

        <form
          onSubmit={onSubmit}
          className="rise space-y-4 rounded-lg border border-line bg-surface p-6"
          style={{ animationDelay: "100ms" }}
        >
          <Field
            id="email"
            label="Email"
            type="email"
            value={email}
            onChange={setEmail}
            autoComplete="username"
            autoFocus
          />
          <Field
            id="password"
            label="Password"
            type="password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
          />

          {error && (
            <p
              role="alert"
              className="rounded border border-rubric/40 bg-rubric-wash px-3 py-2 text-xs text-rubric"
            >
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy || !email || !password}
            className={cn(
              "flex w-full items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm transition-colors",
              busy || !email || !password
                ? "bg-raised text-ink-faint"
                : "bg-accent text-ground hover:bg-accent-bright",
            )}
          >
            {busy && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>

        {/* There is no public sign-up. Saying so beats leaving people hunting
            for a link that does not exist. */}
        <p className="mt-6 text-center text-xs text-ink-faint">
          Accounts are created by an operator. Run{" "}
          <code className="font-mono text-ink-muted">bun run seed</code> for a local one.
        </p>
      </div>
    </div>
  );
}

function Field({
  id,
  label,
  type,
  value,
  onChange,
  autoComplete,
  autoFocus,
}: {
  id: string;
  label: string;
  type: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  autoFocus?: boolean;
}) {
  return (
    <div>
      <label
        htmlFor={id}
        className="mb-1.5 block font-mono text-[0.6875rem] tracking-widest text-ink-faint uppercase"
      >
        {label}
      </label>
      <input
        id={id}
        type={type}
        value={value}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        onChange={(event) => onChange(event.target.value)}
        className={cn(
          "w-full rounded border border-line bg-inset px-3 py-2 text-sm text-ink",
          "transition-colors placeholder:text-ink-faint focus:border-accent/60 focus:outline-none",
        )}
      />
    </div>
  );
}
