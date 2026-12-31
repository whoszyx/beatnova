// Profiles on this device. Each one has its own library, so switching
// profile really switches your music. There is no Beatnova server and no
// password: a profile is a name, a neutral shade and a library in local storage.
// Discord sign-in (docs/auth.md) creates the same kind of profile.
//
// Pure/testable; storage is injected.

import { LIBRARY_KEY } from './store.js';
import { eventsKey } from './events.js';
import { loadSession, clearSession } from './auth.js';

export const PROFILES_KEY = 'beatnova.profiles.v1';
// Six neutral shades, light to dark. Profiles saved with an old color
// still load: the color is mapped to the nearest shade by lightness.
export const PROFILE_SHADES = Object.freeze(['#f5f5f5', '#d4d4d4', '#a3a3a3', '#737373', '#404040', '#171717']);

const lightness = (hex) => {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex ?? ''));
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
};

/** Any saved color (or none) as one of the six neutral shades. */
export function profileShade(color) {
  if (PROFILE_SHADES.includes(color)) return color;
  const l = lightness(color);
  if (l === null) return PROFILE_SHADES[2];
  return PROFILE_SHADES.reduce((best, shade) =>
    (Math.abs(lightness(shade) - l) < Math.abs(lightness(best) - l) ? shade : best));
}

/** Initial letter color that stays readable on a shade. */
export const shadeInk = (color) => (lightness(profileShade(color)) > 0.35 ? '#000000' : '#ffffff');
export const libraryKey = (profileId) => `beatnova.library.${profileId}`;

function normalizeProfile(input) {
  const name = String(input?.name ?? '').trim().slice(0, 40);
  if (!input?.id || !name) return null;
  return {
    id: String(input.id),
    name,
    color: profileShade(input.color),
    provider: typeof input.provider === 'string' ? input.provider : 'guest',
    email: input.email ?? null,
    avatarUrl: input.avatarUrl ?? null,
  };
}

export class Profiles {
  constructor(storage) {
    this.storage = storage;
    this.list = [];
    this.activeId = null;
    this.#load();
  }

  get active() {
    return this.list.find((p) => p.id === this.activeId) ?? null;
  }

  #load() {
    try {
      const data = JSON.parse(this.storage.getItem(PROFILES_KEY) ?? 'null');
      this.list = (Array.isArray(data?.profiles) ? data.profiles : []).map(normalizeProfile).filter(Boolean);
      this.activeId = this.list.some((p) => p.id === data?.activeId) ? data.activeId : null;
    } catch { /* corrupt: start with no profiles */ }
    if (this.list.length) return;
    // Before 0.6 there was one session and one shared library.
    const old = loadSession(this.storage);
    if (old) {
      this.add({ ...old.profile, id: old.provider === 'guest' ? undefined : `${old.provider}:${old.profile.id}`, provider: old.provider });
      clearSession(this.storage);
    }
  }

  save() {
    try {
      this.storage.setItem(PROFILES_KEY, JSON.stringify({ activeId: this.activeId, profiles: this.list }));
    } catch { /* storage full/blocked: this run only */ }
  }

  /** Create (or refresh, for a returning Discord user) and sign in. */
  add(input) {
    const id = input.id ?? `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    const existing = this.list.find((p) => p.id === id);
    const profile = normalizeProfile({ ...existing, ...input, id, color: input.color ?? existing?.color });
    if (!profile) return null;
    // The first profile inherits the library saved by older versions.
    if (!this.list.length) {
      try {
        const legacy = this.storage.getItem(LIBRARY_KEY);
        if (legacy && !this.storage.getItem(libraryKey(id))) this.storage.setItem(libraryKey(id), legacy);
      } catch { /* nothing to inherit */ }
    }
    this.list = existing ? this.list.map((p) => (p.id === id ? profile : p)) : [...this.list, profile];
    this.activeId = id;
    this.save();
    return profile;
  }

  update(id, patch) {
    const next = normalizeProfile({ ...this.list.find((p) => p.id === id), ...patch, id });
    if (!next || !this.list.some((p) => p.id === id)) return null;
    this.list = this.list.map((p) => (p.id === id ? next : p));
    this.save();
    return next;
  }

  select(id) {
    if (!this.list.some((p) => p.id === id)) return null;
    this.activeId = id;
    this.save();
    return this.active;
  }

  signOut() {
    this.activeId = null;
    this.save();
  }

  /** Delete a profile and its library from this device. */
  remove(id) {
    if (!this.list.some((p) => p.id === id)) return false;
    this.list = this.list.filter((p) => p.id !== id);
    if (this.activeId === id) this.activeId = null;
    try {
      this.storage.removeItem(libraryKey(id));
      this.storage.removeItem(eventsKey(id));
      // Otherwise the next first profile would inherit the old copy.
      if (!this.list.length) this.storage.removeItem(LIBRARY_KEY);
    } catch { /* already gone */ }
    this.save();
    return true;
  }
}
