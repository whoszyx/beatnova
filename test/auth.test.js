import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTH_CONFIG, DEFAULT_DISCORD_CLIENT_ID, isProviderConfigured } from '../src/config/auth.js';
import {
  buildAuthUrl,
  parseAuthCallback,
  parseDiscordProfile,
  makeGuestProfile,
  makeState,
  loadSession,
  saveSession,
  clearSession,
  fetchProfile,
  SESSION_KEY,
} from '../src/auth.js';
import { memoryStorage } from '../src/store.js';

test('AUTH_CONFIG bakes in the Discord client ID, Discord only', () => {
  assert.equal(DEFAULT_DISCORD_CLIENT_ID, '1587983244438143059');
  assert.equal(AUTH_CONFIG.discord.clientId, DEFAULT_DISCORD_CLIENT_ID);
  assert.equal('google' in AUTH_CONFIG, false);
  assert.equal(isProviderConfigured(AUTH_CONFIG, 'discord'), true);
  assert.equal(isProviderConfigured({ discord: { clientId: '  ' } }, 'discord'), false);
  assert.equal(isProviderConfigured({ discordClientId: 'xyz' }, 'discord'), true);
  assert.equal(isProviderConfigured(null, 'discord'), false);
  assert.equal(isProviderConfigured({ discord: { clientId: 'abc' } }, 'google'), false);
});

test('buildAuthUrl builds the Discord implicit-flow URL, Google is gone', () => {
  const discord = new URL(buildAuthUrl('discord', {
    clientId: 'd-id', redirectUri: 'http://127.0.0.1:5173/', state: 's1',
  }));
  assert.equal(discord.origin + discord.pathname, 'https://discord.com/oauth2/authorize');
  assert.equal(discord.searchParams.get('client_id'), 'd-id');
  assert.equal(discord.searchParams.get('redirect_uri'), 'http://127.0.0.1:5173/');
  assert.equal(discord.searchParams.get('response_type'), 'token');
  assert.equal(discord.searchParams.get('scope'), 'identify email');
  assert.equal(discord.searchParams.get('state'), 's1');

  assert.throws(() => buildAuthUrl('google', { clientId: 'x', redirectUri: 'y' }), /Unknown auth provider/);
  assert.throws(() => buildAuthUrl('discord', { redirectUri: 'y' }), /clientId/);
  assert.throws(() => buildAuthUrl('discord', { clientId: 'x' }), /redirectUri/);
});

test('parseAuthCallback reads fragment, full URL, errors, and junk', () => {
  assert.deepEqual(
    parseAuthCallback('#access_token=tok123&token_type=Bearer&state=abc'),
    { accessToken: 'tok123', state: 'abc', error: null },
  );
  assert.deepEqual(
    parseAuthCallback('http://localhost:5173/#access_token=tok&state=xyz'),
    { accessToken: 'tok', state: 'xyz', error: null },
  );
  assert.deepEqual(
    parseAuthCallback('#error=access_denied&state=abc'),
    { accessToken: null, state: 'abc', error: 'access_denied' },
  );
  assert.deepEqual(parseAuthCallback(''), { accessToken: null, state: null, error: null });
  assert.deepEqual(parseAuthCallback(null), { accessToken: null, state: null, error: null });
  assert.deepEqual(parseAuthCallback('http://localhost:5173/'), { accessToken: null, state: null, error: null });
});

test('profile parser normalizes Discord payloads', () => {
  assert.deepEqual(
    parseDiscordProfile({ id: '42', username: 'zyx', global_name: 'Zix', email: 'z@example.com', avatar: 'abc123' }),
    {
      provider: 'discord', id: '42', name: 'Zix', email: 'z@example.com',
      avatarUrl: 'https://cdn.discordapp.com/avatars/42/abc123.png?size=128',
    },
  );
  // Animated avatars are GIFs; missing avatar/email become null.
  const animated = parseDiscordProfile({ id: '42', username: 'zyx', avatar: 'a_deadbeef' });
  assert.equal(animated.avatarUrl, 'https://cdn.discordapp.com/avatars/42/a_deadbeef.gif?size=128');
  assert.equal(animated.name, 'zyx');
  assert.equal(animated.email, null);
  assert.equal(parseDiscordProfile({ id: '42', username: 'zyx', avatar: null }).avatarUrl, null);
  assert.equal(parseDiscordProfile({ username: 'no-id' }), null);
});

test('makeGuestProfile trims and defaults', () => {
  assert.deepEqual(makeGuestProfile('  Nova Fan '), {
    provider: 'guest', id: 'guest', name: 'Nova Fan', email: null, avatarUrl: null,
  });
  assert.equal(makeGuestProfile('').name, 'Guest');
  assert.equal(makeGuestProfile().name, 'Guest');
});

test('makeState returns distinct non-empty strings', () => {
  const a = makeState();
  const b = makeState();
  assert.equal(typeof a, 'string');
  assert.ok(a.length >= 16);
  assert.notEqual(a, b);
});

test('session persistence round-trips, guest needs no token', () => {
  const storage = memoryStorage();
  assert.equal(loadSession(storage), null);

  const guest = makeGuestProfile('Nova');
  const saved = saveSession(storage, { profile: guest, provider: 'guest' });
  assert.equal(saved.provider, 'guest');
  assert.equal('accessToken' in saved, false);
  assert.equal(typeof saved.savedAt, 'number');

  const loaded = loadSession(storage);
  assert.deepEqual(loaded.profile, guest);
  assert.equal(loaded.provider, 'guest');

  const profile = parseDiscordProfile({ id: '9', username: 'zed' });
  saveSession(storage, { profile, provider: 'discord', accessToken: 'tok' });
  assert.equal(loadSession(storage).accessToken, 'tok');

  clearSession(storage);
  assert.equal(loadSession(storage), null);
});

test('session persistence survives corrupt/invalid storage', () => {
  const storage = memoryStorage();
  storage.setItem(SESSION_KEY, '{not json');
  assert.equal(loadSession(storage), null);
  storage.setItem(SESSION_KEY, JSON.stringify({ provider: 'discord' })); // no profile
  assert.equal(loadSession(storage), null);
  assert.equal(saveSession(storage, { provider: 'discord' }), null);
  assert.equal(loadSession(null), null);
});

test('fetchProfile hits the Discord endpoint with Bearer token', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, status: 200, json: async () => ({ id: '2', username: 'zyx', avatar: null }) };
  };
  const discord = await fetchProfile('discord', 'dtok', fetchImpl);
  assert.equal(discord.provider, 'discord');
  assert.equal(calls[0].url, 'https://discord.com/api/users/@me');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer dtok');
  await assert.rejects(fetchProfile('google', 'tok', fetchImpl), /Unknown auth provider/);
});

test('fetchProfile throws with status on HTTP errors', async () => {
  const fetchImpl = async () => ({ ok: false, status: 401, json: async () => ({}) });
  await assert.rejects(fetchProfile('discord', 'bad', fetchImpl), (err) => err.status === 401);
  await assert.rejects(fetchProfile('discord', '', fetchImpl), /accessToken/);
  await assert.rejects(fetchProfile('spotify', 'tok', fetchImpl), /Unknown auth provider/);
});
