// Device settings: look and playback. Pure/testable; storage is injected.
//
// CSS contract (applySettings sets these on the root element):
//   html[data-theme]       "dark" (Black) | "light" (White), resolved
//                          from "system" (Match device) when saved so
//   html[data-density]     "comfortable" | "compact"
//   html[data-sidebar]     "expanded" | "collapsed"
//   html[data-motion]      "on" | "off"
// The interface is strictly black and white; the tokens live in
// src/style.css. Only photos (covers, artist and profile pictures)
// keep color.

export const SETTINGS_KEY = 'beatnova.settings.v1';

export const DEFAULT_SETTINGS = Object.freeze({
  theme: 'dark',
  density: 'comfortable',
  sidebarCollapsed: false,
  motion: true,
  autoplay: true,
  discordRpc: true,
  fade: 0,
  speed: 1,
  country: 'us',
});

// Browser chrome color per resolved theme (matches --bg in style.css).
export const THEME_COLORS = Object.freeze({ dark: '#000000', light: '#ededed' });

export const FADE_STEPS = Object.freeze([0, 2, 4, 8]);
export const SPEED_STEPS = Object.freeze([0.75, 1, 1.25, 1.5]);

const oneOf = (value, options, fallback) => (options.includes(value) ? value : fallback);

// Merge untrusted input over the defaults, dropping anything invalid.
// Settings saved by older versions may carry removed keys (accent,
// glow); they are ignored, never an error.
// Always returns a complete, safe settings object.
export function normalizeSettings(input) {
  const src = input && typeof input === 'object' ? input : {};
  const d = DEFAULT_SETTINGS;
  return {
    theme: oneOf(src.theme, ['dark', 'light', 'system'], d.theme),
    density: oneOf(src.density, ['comfortable', 'compact'], d.density),
    sidebarCollapsed: src.sidebarCollapsed === true,
    motion: src.motion !== false,
    autoplay: src.autoplay !== false,
    discordRpc: src.discordRpc !== false,
    fade: oneOf(src.fade, FADE_STEPS, d.fade),
    speed: oneOf(src.speed, SPEED_STEPS, d.speed),
    country: /^[a-z]{2}$/.test(src.country) ? src.country : d.country,
  };
}

export function loadSettings(storage) {
  try {
    return normalizeSettings(JSON.parse(storage?.getItem(SETTINGS_KEY) ?? 'null'));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

// Persists the normalized settings and returns them (even if storage
// is full/blocked, so the caller can still apply them for this run).
export function saveSettings(storage, settings) {
  const normalized = normalizeSettings(settings);
  try {
    storage?.setItem(SETTINGS_KEY, JSON.stringify(normalized));
  } catch {
    // Keep running with the in-memory settings.
  }
  return normalized;
}

export function resolveTheme(theme, prefersLight = false) {
  if (theme === 'system') return prefersLight ? 'light' : 'dark';
  return theme === 'light' ? 'light' : 'dark';
}

/** The saved value a one-click Black/White switch should store. */
export function toggledTheme(settings, prefersLight = false) {
  return resolveTheme(normalizeSettings(settings).theme, prefersLight) === 'dark' ? 'light' : 'dark';
}

export function applySettings(settings, rootEl, { prefersLight = false } = {}) {
  const normalized = normalizeSettings(settings);
  if (!rootEl) return normalized;
  const theme = resolveTheme(normalized.theme, prefersLight);
  Object.assign(rootEl.dataset, {
    theme,
    density: normalized.density,
    sidebar: normalized.sidebarCollapsed ? 'collapsed' : 'expanded',
    motion: normalized.motion ? 'on' : 'off',
  });
  const meta = rootEl.ownerDocument?.querySelector?.('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_COLORS[theme]);
  return normalized;
}
