/**
 * Theme.
 *
 * Three states, not two. A reader who has never touched the toggle should get
 * whatever their machine is set to, which means the document is left UNSTAMPED
 * and `prefers-color-scheme` decides; only an explicit choice writes the
 * attribute. The previous version stamped `dark` on every load, so the OS
 * preference could never be heard and a light-mode reader was shown a dark app
 * they had not asked for.
 */

const KEY = "ilmi-theme";
export type Theme = "dark" | "light";

/** The reader's explicit choice, or null if they have never made one. */
export function storedTheme(): Theme | null {
  try {
    const value = localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    // Private browsing and blocked site data both throw here. Follow the OS.
    return null;
  }
}

/** What the OS asks for. Light when it has no opinion. */
export function systemTheme(): Theme {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** What is actually on screen right now. */
export function resolvedTheme(): Theme {
  return storedTheme() ?? systemTheme();
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // The theme still applies for this session; it just will not be remembered.
  }
}

/**
 * Called before the first paint.
 *
 * Deliberately does nothing when there is no stored choice — leaving the
 * attribute off is what lets the CSS follow the OS.
 */
export function initTheme(): void {
  const stored = storedTheme();
  if (stored) document.documentElement.dataset.theme = stored;
}

export function toggleTheme(): Theme {
  const next: Theme = resolvedTheme() === "dark" ? "light" : "dark";
  applyTheme(next);
  return next;
}
