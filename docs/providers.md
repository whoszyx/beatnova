# Loptune providers

Loptune's core never talks to a music service directly. Everything goes
through **providers** — small modules that search a catalog and hand back
playable tracks. This is the main contribution surface: adding a provider
adds a whole catalog to Loptune without touching the player, queue, or UI.

## The interface

A provider is a plain object (or class instance) with:

```js
export const myProvider = {
  id: 'myprovider',              // unique, lowercase, used in track ids
  name: 'My Provider',           // shown in the UI
  description: 'One honest line about what this plays.',
  isPreviewProvider: false,      // must stay false: full songs only

  // Required: search the catalog. Return Track[] (see below).
  // Respect the AbortSignal so stale searches can be cancelled.
  async search(query, { limit = 30, signal } = {}) { /* ... */ },

  // Required: resolve a playable stream URL for a track.
  async getStreamUrl(track) { return track.streamUrl; },

  // Optional: curated home rows. Loptune's home uses search seeds today.
  async homeSection(seed, { limit = 18, signal } = {}) { /* ... */ },
};
```

Register it in `src/providers/index.js`:

```js
import { myProvider } from './myprovider.js';
export const providers = [youtubeMusicProvider, myProvider];
```

That's it. Search, queue, playlists, liked songs, and the player all work
with your tracks automatically.

## The Track shape

```js
{
  id: 'myprovider:12345',   // MUST be `${providerId}:${uniqueId}` — stable across sessions
  provider: 'myprovider',
  title: 'Song title',
  artist: 'Artist name',
  album: 'Album name',      // '' if unknown
  artwork: 'https://…/400x400.jpg', // or null — UI draws a gradient tile
  durationMs: 213000,       // full track length, or null if unknown
  streamUrl: 'https://…',   // playable URL, or null if resolved lazily
  isPreview: false,         // always false; preview tracks are dropped
  sourceUrl: 'https://…'    // optional link back to the source
}
```

Rules that keep the app honest and robust:

- **Full songs only.** Loptune has no previews. If your source only
  exposes short clips, it does not belong here; never present a preview
  as a full song.
- **Stable ids.** Liked songs and playlists persist track metadata by id.
  If your ids change between sessions, users' libraries break.
- **Fail soft.** Throw on network errors; the registry catches per-provider
  failures so one dead provider never sinks search.
- **No keys in the repo.** If your provider needs an API key, read it from
  user settings / environment and document how users get their own.
- **Respect the source's terms.** Document any ToS caveats in your provider
  file header, like `src/providers/youtube-music.js` does.

## Shipped providers

| Provider | File | Plays | Notes |
|---|---|---|---|
| YouTube Music | `src/providers/youtube-music.js` | Full songs (anonymous) | Innertube via `youtubei.js`; see CORS matrix + ToS note below |
| Audius | `src/providers/audius.js` | Full songs from independent artists | Open API, CORS allowed, so it also works in a deployed web build |
| Internet Archive | `src/providers/archive.js` | Public audio items | No key; audio file URLs are resolved from item metadata |
| Radio Browser | `src/providers/radio.js` | Live stations | Community directory; HTTPS streams only. Used by the Radio page, not by search |

Search merges providers and drops anything flagged as a preview.
One provider failing never sinks search; its error is shown honestly.

Offline downloads reuse each provider's full-song stream resolution
(`catalog.streamUrl`), then fetch the audio as binary: YouTube Music
through the Rust `ytm_fetch_binary` Range command on desktop (the
`/yt-media` proxy in web dev), Audius directly. Songs are kept in the
app's own IndexedDB storage for in-app offline playback only — never
as files on the device, never exported. Live radio is excluded.

### YouTube Music provider + CORS matrix

Innertube endpoints send no CORS headers, so *where* Loptune runs
decides how (or whether) this provider works:

| Runtime | How it connects | Full songs? |
|---|---|---|
| Tauri desktop | The app's Rust `ytm_fetch` command (headers as plain JSON, host allowlist in Rust) | ✅ intended path |
| Web dev (`npm run dev`) | Vite dev proxy routes by host: `www.youtube.com` → `/yt-player`, `music.youtube.com` → `/ytm-proxy` (see `vite.config.js`) | ✅ for development |
| Deployed web | Browser fetch is CORS-blocked | ❌ provider reports unavailable; Audius answers instead (`src/catalog.js`, `backup`) |
| Node (`npm run test:live`) | Direct fetch | ✅ if the IP isn't bot-blocked |

Stream resolution follows the Metrolist/InnerTubeX behavior model
(implemented from documented behavior and public client definitions —
no GPL code copied):

1. **visitorData first.** One `/sw.js_data` request, persisted
   (localStorage / memory in Node), sent in `context.client.visitorData`
   and `X-Goog-Visitor-Id` on every `/player` request. Without it many
   tracks answer `LOGIN_REQUIRED`.
2. **Tokenless clients first.** Direct `/player` POSTs as `VISIONOS`
   (full adaptive audio, no n-signature, no PO token), then
   `IOS_PRODUCER` (only muxed itag 18, ~96 kbps AAC, but needs no
   token/session), then the music client with deciphering, then
   iOS/Android, with `ANDROID_VR` last — YouTube now wants a PO token
   for it, so its URLs resolve and then 403 at the CDN.
3. **Probe before play.** A `/player` OK does not mean the URL is
   served; every candidate is checked with an open-ended Range probe
   (dev mode via the `/yt-media` proxy route, audio itself unproxied)
   and refused URLs fall through to the next client. If the whole
   chain is session-refused (`LOGIN_REQUIRED` / CDN 403), the visitor
   session is replaced once and the chain retries.
4. Per-client attempts log to the console as `[Loptune/YTM] CLIENT: …`,
   are recorded in Settings > Diagnostics (copyable, no tokens/stream
   URLs), and `npm run test:live` prints the winning client.

Desktop transport note: tauri-plugin-http cannot carry Innertube's
identity headers — its JS wraps them in `new Headers()`/`new Request()`
inside WebView2, which strip forbidden headers (User-Agent, Origin,
Referer, Cookie), and reqwest sends no User-Agent of its own, so
YouTube bot-checked desktop requests and playback fell back to
previews. The `ytm_fetch` Rust command receives headers as a plain
JSON array and sets them verbatim; that is the whole fix.

Sources: yt-dlp's public `INNERTUBE_CLIENTS` definitions
(https://github.com/yt-dlp/yt-dlp/commit/7940e14e3fdda9b6030053bc5800060e0e416ce1
for `IOS_PRODUCER`), youtubei.js 18.3 `Constants.CLIENTS` for
`VISIONOS`, and Metrolist/InnerTubeX's documented client behavior.

Reality checks, verified 2026-12-30: from a datacenter IP, YouTube
answers Innertube search with **HTTP 403 (bot check)** — expect the same
on some VPNs. YouTube may demand a PO token or login at any time, and
YouTube Music is region-restricted. The provider is anonymous-only (no
login/cookie handling), caches searches (5 min) and stream URLs
(30 min, refetched once on playback error), times out hung requests,
and its failures are visible in Settings → Diagnostics.

> **ToS note:** accessing YouTube Music via Innertube may violate
> YouTube's Terms of Service. Loptune is not affiliated with, funded,
> authorized, or endorsed by YouTube or Google.

## Wanted providers (good first contributions)
- **SoundCloud** — public API / widget streams.
- **Jamendo / Free Music Archive** — fully legal full-song catalogs.
- **Subsonic / Jellyfin** — stream from your own home server.

Open an issue before starting a big provider so work doesn't collide.
