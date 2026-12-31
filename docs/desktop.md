# Beatnova desktop (Tauri)

Beatnova's desktop app is the same web frontend wrapped in a native window
with [Tauri v2](https://tauri.app). The scaffold lives in `src-tauri/`
(window config, bundle id `app.beatnova`, icon, minimal Rust shell).

> **Status:** the Windows installer builds in GitHub Actions
> (`.github/workflows/desktop.yml`) — no local Rust needed. A manual
> run needs the workflow on the default branch; a version tag
> (`v0.6.0`) builds and publishes a Release with the installer.
> Local builds (below) need the Rust toolchain.

## Get the Windows installer from GitHub Actions

1. Merge the branch carrying `.github/workflows/desktop.yml` to the
   default branch (GitHub only offers "Run workflow" for workflows
   there), or push a `v*` tag pointing at a commit that contains it.
2. Actions tab → **Desktop (Windows)** → **Run workflow** (manual), or
   just push the tag for a Release build.
3. Download the `beatnova-windows-installer` artifact from the run,
   or the installer from the Release page on a tag build.

The workflow runs the test suite, generates the black-and-white icon
set from `assets/logo.svg`, and builds the NSIS installer. Optional
Discord sign-in works out of the box (public client ID baked in);
`VITE_DISCORD_CLIENT_ID` overrides it for forks (see docs/auth.md).

## Prerequisites

1. **Node.js 20+** (24 recommended) and npm.
2. **Rust** via [rustup](https://rustup.rs) — `rustc --version` should work.
3. Platform webview + build tools:
   - **Windows:** Microsoft Edge **WebView2** runtime (preinstalled on
     Windows 10/11 in most cases) and the **Visual Studio C++ Build Tools**
     ("Desktop development with C++" workload) for the Rust MSVC toolchain.
   - **macOS:** Xcode Command Line Tools (`xcode-select --install`).
   - **Linux:** `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`,
     `librsvg2-dev`, `patchelf` (package names vary by distro — see the
     Tauri prerequisites page).

Full, always-current list: https://tauri.app/start/prerequisites/

## Run the desktop app in dev

```bash
npm install
npm run desktop
```

This starts Vite on `http://127.0.0.1:5173` and opens the Beatnova window.
Frontend changes hot-reload; Rust changes rebuild the shell.

## Build an installer

```bash
npm run desktop:build
```

Output lands in `src-tauri/target/release/bundle/` (`.msi`/`.exe` on
Windows, `.dmg` on macOS, `.AppImage`/`.deb` on Linux). First build
compiles Rust dependencies and takes a few minutes.

## Notes for contributors

- App identity: product name **Beatnova**, identifier **`app.beatnova`**
  (matches the brand pack; don't change it — OSes treat it as the app).
- Icon: generated from the black-and-white `assets/logo.svg` with
  `npx tauri icon assets/logo.svg` (CI does this automatically; run it
  once before a local release build). The generated files are build
  output, not committed.
- Discord Rich Presence lives in `src-tauri/src/rpc.rs` (direct IPC
  to the Discord desktop app, same client ID as sign-in) with the
  payload builder in `src/rpc.js`. It shows "Listening to Beatnova"
  with track, artist, cover art and progress while a song plays;
  paused shows Paused, no track clears it. Toggle: Settings >
  Playback > Discord Rich Presence (on by default, desktop only).
  Users also need Discord's own activity sharing on (Discord
  Settings > Activity Privacy > "Share your detected activities").
  Optional polish for the app owner: upload an art asset named
  `beatnova` in the Discord developer portal (your application >
  Rich Presence > Art Assets) — it is the fallback image when a
  track has no cover URL. Buttons ("Get Beatnova") show on other
  people's view of your profile, not your own.
- Native features (global media keys, downloads) belong in `src-tauri/src/main.rs`
  as Tauri commands, exposed to the frontend behind feature checks so the
  web build keeps working.
