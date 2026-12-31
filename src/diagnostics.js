// Diagnostics log: last YouTube Music stages (search, stream clients,
// probe, playback) so a failure on a user's machine can be copied and
// sent exactly, instead of guessed at. On-device only, capped, and it
// never contains tokens, cookies or stream URLs (hosts only).

export const DIAGNOSTICS_KEY = 'beatnova.diagnostics';
export const MAX_DIAGNOSTIC_ENTRIES = 200;

const clean = (value, max = 300) => String(value ?? '')
  .replace(/https?:\/\/[^\s"']+/gi, (url) => {
    try { return `${new URL(url).origin}/…`; } catch { return '[url]'; }
  })
  .replace(/\b(access_token|token|cookie|authorization)\b[=:]\s*[^\s,;]+/gi, '$1=[redacted]')
  .slice(0, max);

export function createDiagnostics(storage = globalThis.localStorage, { now = Date.now, max = MAX_DIAGNOSTIC_ENTRIES } = {}) {
  let entries = [];
  try {
    const parsed = JSON.parse(storage?.getItem(DIAGNOSTICS_KEY) ?? '[]');
    if (Array.isArray(parsed)) entries = parsed.filter((e) => e && e.stage).slice(-max);
  } catch { entries = []; }

  const persist = () => {
    try { storage?.setItem(DIAGNOSTICS_KEY, JSON.stringify(entries)); } catch { /* memory only */ }
  };

  const api = {
    record(stage, ok, detail = '') {
      const entry = { at: now(), stage: clean(stage, 60), ok: Boolean(ok), detail: clean(detail) };
      entries = [...entries, entry].slice(-max);
      persist();
      return entry;
    },
    list: () => [...entries],
    last: (stage) => [...entries].reverse().find((e) => !stage || e.stage === stage) ?? null,
    clear() { entries = []; persist(); },
    format({ version = '', env = '' } = {}) {
      const head = [
        `Beatnova diagnostics${version ? ` v${version}` : ''}${env ? ` (${env})` : ''}`,
        `Generated ${new Date(now()).toISOString()}`,
        '',
      ];
      if (!entries.length) return [...head, 'No diagnostics recorded yet. Play a song or run the connection check, then copy again.'].join('\n');
      return [...head, ...entries.map((e) =>
        `${new Date(e.at).toISOString()} ${e.ok ? 'OK  ' : 'FAIL'} ${e.stage}${e.detail ? ` — ${e.detail}` : ''}`)].join('\n');
    },
  };
  return api;
}

// Shared instance for provider/player code that has no ctx handy.
export const diagnostics = createDiagnostics();
