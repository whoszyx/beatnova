// Authentication helpers: Discord OAuth (implicit flow) + guest.
//
// Pure and testable: no DOM access, storage and fetch are injected.
// The app flow is:
//   1. state = makeState(); stash it (e.g. sessionStorage) for CSRF check.
//   2. location.href = buildAuthUrl(provider, { clientId, redirectUri, state })
//   3. On return, parseAuthCallback(location.hash) -> { accessToken, state, error }
//      Verify state matches, then fetchProfile(provider, accessToken).
//   4. saveSession(localStorage, { profile, provider, accessToken })
//
// Note: implicit-flow tokens are short-lived and there is no refresh
// token; when a token expires the user signs in again. Guest sessions
// carry no token at all.

export const SESSION_KEY = 'beatnova.session.v1';

const PROVIDERS = {
  discord: {
    authUrl: 'https://discord.com/oauth2/authorize',
    scope: 'identify email',
    profileUrl: 'https://discord.com/api/users/@me',
  },
};

export const AUTH_PROVIDERS = Object.freeze(Object.keys(PROVIDERS));

function providerConfig(provider) {
  const config = PROVIDERS[provider];
  if (!config) throw new Error(`Unknown auth provider: ${provider}`);
  return config;
}

export function buildAuthUrl(provider, { clientId, redirectUri, state } = {}) {
  const config = providerConfig(provider);
  if (!clientId) throw new TypeError(`buildAuthUrl: clientId is required for ${provider}`);
  if (!redirectUri) throw new TypeError('buildAuthUrl: redirectUri is required');
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'token',
    scope: config.scope,
  });
  if (state) params.set('state', state);
  return `${config.authUrl}?${params.toString()}`;
}

// Accepts a full callback URL, a '#access_token=...' fragment, or a bare
// 'access_token=...' string. Always returns the same shape; fields are
// null when absent.
export function parseAuthCallback(hashOrUrl) {
  const empty = { accessToken: null, state: null, error: null };
  if (typeof hashOrUrl !== 'string' || !hashOrUrl) return empty;

  let paramsText = '';
  const hashIndex = hashOrUrl.indexOf('#');
  if (hashIndex >= 0) {
    paramsText = hashOrUrl.slice(hashIndex + 1);
  } else if (hashOrUrl.includes('=')) {
    // Bare parameter string, or a URL whose params landed in the query.
    const queryIndex = hashOrUrl.indexOf('?');
    paramsText = queryIndex >= 0 ? hashOrUrl.slice(queryIndex + 1) : hashOrUrl;
  }
  if (!paramsText) return empty;

  const params = new URLSearchParams(paramsText);
  return {
    accessToken: params.get('access_token') || null,
    state: params.get('state') || null,
    error: params.get('error') || null,
  };
}

// Profile shape everywhere: { provider, id, name, email, avatarUrl }
// with email/avatarUrl null when the provider did not supply them.
// Parsers return null for payloads without a usable id.

export function parseDiscordProfile(json) {
  if (!json || typeof json !== 'object' || !json.id) return null;
  const id = String(json.id);
  const name =
    (typeof json.global_name === 'string' && json.global_name.trim()) ||
    (typeof json.username === 'string' && json.username.trim()) ||
    'Discord user';
  let avatarUrl = null;
  if (typeof json.avatar === 'string' && json.avatar) {
    // Animated avatar hashes start with 'a_' and are served as GIFs.
    const ext = json.avatar.startsWith('a_') ? 'gif' : 'png';
    avatarUrl = `https://cdn.discordapp.com/avatars/${id}/${json.avatar}.${ext}?size=128`;
  }
  return {
    provider: 'discord',
    id,
    name,
    email: typeof json.email === 'string' && json.email ? json.email : null,
    avatarUrl,
  };
}

export function makeGuestProfile(name) {
  const clean = typeof name === 'string' ? name.trim() : '';
  return {
    provider: 'guest',
    id: 'guest',
    name: clean || 'Guest',
    email: null,
    avatarUrl: null,
  };
}

export async function fetchProfile(provider, accessToken, fetchImpl = globalThis.fetch) {
  const config = providerConfig(provider);
  if (!accessToken) throw new TypeError('fetchProfile: accessToken is required');
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchProfile: no fetch implementation available');
  const res = await fetchImpl(config.profileUrl, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  });
  if (!res.ok) {
    const err = new Error(`${provider} profile request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  const json = await res.json();
  const profile = parseDiscordProfile(json);
  if (!profile) throw new Error(`${provider} profile response had no usable id`);
  return profile;
}

// Random CSRF state for the OAuth round-trip.
export function makeState() {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.randomUUID) return cryptoObj.randomUUID();
  if (cryptoObj?.getRandomValues) {
    const bytes = cryptoObj.getRandomValues(new Uint8Array(16));
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

// ---- session persistence ----
// Session shape: { profile, provider, accessToken?, savedAt }
// accessToken is omitted for guests. Storage is any localStorage-like
// adapter ({ getItem, setItem, removeItem }); corrupt or invalid data
// loads as null rather than throwing.

function normalizeSession(session) {
  if (!session || typeof session !== 'object') return null;
  const { profile } = session;
  if (!profile || typeof profile !== 'object' || !profile.id || !profile.name) return null;
  const provider = session.provider || profile.provider;
  if (!provider || typeof provider !== 'string') return null;
  const normalized = {
    profile: {
      provider: profile.provider || provider,
      id: String(profile.id),
      name: String(profile.name),
      email: profile.email ?? null,
      avatarUrl: profile.avatarUrl ?? null,
    },
    provider,
    savedAt: typeof session.savedAt === 'number' ? session.savedAt : null,
  };
  if (session.accessToken) normalized.accessToken = session.accessToken;
  return normalized;
}

export function loadSession(storage) {
  try {
    const raw = storage?.getItem(SESSION_KEY);
    if (!raw) return null;
    return normalizeSession(JSON.parse(raw));
  } catch {
    return null;
  }
}

// Returns the normalized session that was saved, or null if the input
// was invalid or storage rejected the write.
export function saveSession(storage, session) {
  const normalized = normalizeSession(session);
  if (!normalized) return null;
  if (normalized.savedAt === null) normalized.savedAt = Date.now();
  try {
    storage.setItem(SESSION_KEY, JSON.stringify(normalized));
  } catch {
    return null;
  }
  return normalized;
}

export function clearSession(storage) {
  try {
    storage?.removeItem(SESSION_KEY);
    return true;
  } catch {
    return false;
  }
}
