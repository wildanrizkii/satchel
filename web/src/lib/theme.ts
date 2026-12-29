export type ThemeMode = "light" | "dark";
export type ThemePreference = "light" | "dark" | "system";

const THEME_STORAGE_KEY = "satchel-theme";

let themeSwitchRaf = 0;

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
  const root = document.documentElement;
  const nextDark = theme === "dark";
  const currentlyDark = root.classList.contains("dark");
  if (nextDark === currentlyDark && root.style.colorScheme === theme) {
    return;
  }

  if (themeSwitchRaf && typeof window !== "undefined") {
    window.cancelAnimationFrame(themeSwitchRaf);
    themeSwitchRaf = 0;
  }

  root.classList.add("theme-switching");
  root.classList.toggle("dark", nextDark);
  root.style.colorScheme = theme;

  // Flush computed styles while transitions are disabled so all components flip atomically.
  void root.offsetHeight;

  if (typeof window !== "undefined") {
    themeSwitchRaf = window.requestAnimationFrame(() => {
      themeSwitchRaf = 0;
      root.classList.remove("theme-switching");
    });
  } else {
    root.classList.remove("theme-switching");
  }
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
