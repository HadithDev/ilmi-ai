/**
 * Theme persistence.
 *
 * Applied to the document element before React mounts, so a returning user
 * does not see a flash of the wrong theme while the bundle parses.
 */

const KEY = "ilmi-theme";
export type Theme = "dark" | "light";

export function storedTheme(): Theme {
  const value = localStorage.getItem(KEY);
  return value === "light" ? "light" : "dark";
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem(KEY, theme);
}

export function toggleTheme(): Theme {
  const next: Theme = storedTheme() === "dark" ? "light" : "dark";
  applyTheme(next);
  return next;
}
