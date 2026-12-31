// OAuth client configuration (Discord only).
//
// The Discord client ID is a public identifier (not a secret) for the
// implicit flow used by src/auth.js, so the official Beatnova Discord
// application ID is baked in as the default and sign-in works out of
// the box with no .env. Forks can override it at build time:
//
//   VITE_DISCORD_CLIENT_ID=...   (Discord Developer Portal, application ID)
//
// In Node (tests) `import.meta.env` is undefined, so optional chaining
// falls back to the default instead of throwing.
export const DEFAULT_DISCORD_CLIENT_ID = '1587983244438143059';

function cleanId(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  return id || null;
}

export const AUTH_CONFIG = Object.freeze({
  discord: Object.freeze({
    clientId: cleanId(import.meta.env?.VITE_DISCORD_CLIENT_ID) ?? DEFAULT_DISCORD_CLIENT_ID,
  }),
});

// Accepts the AUTH_CONFIG shape ({ discord: { clientId } }) and, for
// convenience in tests/callers, flat shapes ({ discordClientId } or
// { discord: '<id>' }).
export function isProviderConfigured(config, provider) {
  if (!config || typeof provider !== 'string') return false;
  const entry = config[provider];
  if (typeof entry === 'string') return Boolean(cleanId(entry));
  if (entry && typeof entry === 'object') return Boolean(cleanId(entry.clientId));
  return Boolean(cleanId(config[`${provider}ClientId`]));
}
