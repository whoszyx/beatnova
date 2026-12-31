# Beatnova

![Beatnova banner](assets/banner.svg)

**Feel the beat. Own the music.**

Beatnova is a free, open-source music player — desktop + web first, built
around a **provider plugin architecture**: the core is a fast, beautiful
player, and catalogs plug in as providers anyone can contribute.

No ads. No tracking. No password. Pick a name and press play; your library
stays on your device.

> **Honest status:** Beatnova is **full songs only** — there are no
> 30-second previews anywhere. The **YouTube Music provider**
> (anonymous, unofficial Innertube) powers search, albums, artists,
> charts and genres in the **desktop app** and in **web dev**
> (`npm run dev`, via a dev proxy). A deployed web build can't call
> Innertube (no CORS headers), so there it shows an honest error
> instead of music. YouTube can bot-block some IPs (datacenter/VPN) or
> demand login/PO token at any time — failures show a clear error with
> retry (Settings > Diagnostics has the exact stage that failed),
> never a crash and never a preview. Using YouTube Music this way may
> violate YouTube's Terms of Service; Beatnova is not affiliated with
> YouTube or Google. Details: [docs/providers.md](docs/providers.md).

## Features

- **Strictly black and white.** Black theme, White theme, or match your
  device (top-bar switch, `T`, or Settings). Only cover art keeps color.
  The seek bar is drawn as wave bars, like the logo.
- **Full songs only** through the YouTube Music provider (desktop + web
  dev): search any song, open any artist or album, play it all. No
  previews, no 30-second clips.
- **Home** with your recent songs, live top songs, the genres you choose
  (Moroccan, Raï, Afrobeats, French rap and more) — and, once you have
  listened, recommendations from your own listening: Continue listening,
  your top tracks and artists this week, Jump back in, and Because you
  listened to. Worked out on this device from your listening data;
  nothing is sent anywhere (Settings > Your data to export or clear it).
- **Explore and Charts**: grouped search, 18 genres, and Top 50 trending
  full songs.
- **Artist and album pages** that work on every host, with follow and save.
- **Library**: playlists with covers, filter, sort and undo; saved albums;
  followed artists; listening history.
- **Player**: queue with drag to reorder, shuffle, repeat, sleep timer,
  fades, speed, media keys, and similar songs when the queue ends.
- **Full screen player** with synced lyrics; click a line to jump to it.
- **Profiles**: several people can share a device, each with their own
  library. Discord sign-in built in, no setup
  ([docs/auth.md](docs/auth.md)).
- **Discord Rich Presence** (desktop): the song you are playing shows
  on your Discord profile with cover and progress, like Spotify.
  Toggle in Settings > Playback; needs the Discord desktop app open.
- **Settings that do something**: Black, White or matching theme, spacing,
  animations, home genres, backup and restore.
- **Keyboard shortcuts** (press `?`), phone layout, reduced motion.
- **No dead buttons**: a test fails if any control has no action.

## Quick start (web)

Requires **Node.js 20+** (24 recommended). No native dependencies —
`npm install` works on a plain Windows machine.

```bash
git clone https://github.com/whoszyx/beatnova.git
cd beatnova
npm install
npm run dev
```

Open http://127.0.0.1:5173, make a profile and press play.

```bash
npm test        # unit tests: queue, store, provider parsers, fallback
npm run test:live  # live YouTube Music smoke test (network-dependent)
npm run build   # production build into dist/
```

## Desktop

**Windows installer, no Rust needed:** the
[Desktop workflow](.github/workflows/desktop.yml) builds it on GitHub.
Once it is on the default branch: Actions tab → **Desktop (Windows)** →
**Run workflow**, then download the `beatnova-windows-installer`
artifact. Pushing a version tag (`v0.6.0`) also publishes a GitHub
Release with the installer attached.

Build it yourself instead:

```bash
npm install
npx tauri icon assets/logo.svg   # mono icon set (once)
npm run desktop                  # dev window (needs Rust + platform webview)
npm run desktop:build            # installer
```

Prerequisites (Rust, WebView2 on Windows, …) and current status:
[docs/desktop.md](docs/desktop.md). Sign-in (device profiles, optional
Discord): [docs/auth.md](docs/auth.md).

## Your data and privacy

There is no Beatnova server, no account sync and no tracking. Each
profile's library (likes, playlists, history) and listening data
(plays, skips, likes, searches — capped at the last 2,000 events) live
in local storage on your device, per profile. Home recommendations
are computed from that data locally. Export or clear everything in
Settings > Your data; deleting a profile deletes its data with it.

## How it works

```
src/
  app.js               State, routing and painting (vanilla JS, no framework)
  actions.js           What every button, form and field does, in one table
  catalog.js           One place to ask for music; full songs only
  diagnostics.js       Last YouTube Music stages, copyable from Settings
  views/               One file per kind of page
  ui/                  Icons, shared markup, menus, dialogs, wave bars
  player/controller.js Audio, retries, fades, sleep timer, media keys
  player/queue.js      Pure queue logic (shuffle/repeat/order)
  store.js             One profile's library, with backup and restore
  events.js            Listening events + home recommendation ranking
  profiles.js          Profiles on this device
  customize.js         Device settings
  auth.js              Discord OAuth helpers
  lyrics.js            LRCLIB synced lyrics + LRC parsing
  style.css            Design tokens and layout
  providers/
    index.js           Registry + search-all fan-out + merge/dedupe
    youtube-music.js   YouTube Music (Innertube): full songs, anonymous
src-tauri/             Desktop shell (Tauri v2)
test/                  node:test suites
docs/                  Provider, desktop, and auth guides
```

Stack choice: **Vite + vanilla JS**. The app is one screen with a player;
a framework would add weight without adding power, and vanilla keeps the
contributor door wide open. The testable logic (queue, store, parsers)
lives in framework-free modules.

### Why providers?

A Metrolist-style full-song client needs the unofficial YouTube Music
(Innertube) API — powerful, but fragile and ToS-gray. Beatnova isolates
that risk in a **provider**: if YouTube changes the rules tomorrow, the
player, library and charts keep working, and the YTM provider can be
fixed or replaced without touching core. Same for every future
full-song catalog.

## Roadmap

- [x] **YouTube Music provider** (Innertube) — full-song streaming
      (desktop + web dev; verify on a home connection)
- [ ] SoundCloud + Jamendo providers
- [x] Synced lyrics (LRCLIB + YouTube Music fallback)
- [x] Artist/album pages, trending, grouped search
- [x] Profiles, plus Discord sign-in (works out of the box)
- [ ] Downloads / offline cache
- [x] Discord Rich Presence (desktop)
- [ ] Listen-together rooms
- [ ] Arabic / French / English UI
- [ ] Mobile (Tauri mobile or PWA)

## Contributing

The best first contribution is a **provider** — see
[docs/providers.md](docs/providers.md) and [CONTRIBUTING.md](CONTRIBUTING.md).
Desktop build verification on Windows/macOS/Linux is also very welcome.

## License

[MIT](LICENSE) © zyx

Beatnova is not affiliated with YouTube, Google, or Spotify.
