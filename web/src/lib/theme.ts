export type ThemeMode = "light" | "dark";
export type ThemePreference = "light" | "dark" | "system";

const THEME_STORAGE_KEY = "satchel-theme";

export function getInitialThemePreference(): ThemePreference {
  if (typeof window === "undefined") return "system";
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark" || saved === "system") return saved;
  } catch {
    // Ignore storage access errors in restricted browsing modes.
  }
  return "system";
}

export function resolveTheme(pref: ThemePreference): ThemeMode {
  if (pref === "light" || pref === "dark") return pref;
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

export function getInitialTheme(): ThemeMode {
  return resolveTheme(getInitialThemePreference());
}

export function applyTheme(theme: ThemeMode) {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.documentElement.style.colorScheme = theme;
}

export function saveThemePreference(pref: ThemePreference) {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    // Ignore storage access errors.
  }
}

export function saveTheme(theme: ThemeMode) {
  saveThemePreference(theme);
}
