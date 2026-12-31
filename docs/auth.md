# Beatnova profiles and Discord sign-in

Beatnova works immediately with a **profile on this device**: a name, a
shade and a library in local storage. No account, no server. Each
profile has its own library, and there is no password, so anyone who
uses this device can open any profile on it.

**Continue with Discord** is a real OAuth 2.0 flow and works out of
the box — the official Beatnova Discord application ID (a public
identifier, not a secret) is baked into the app. No `.env` setup
needed. Discord is the only sign-in provider.

## How it works

1. Clicking Continue with Discord sends you to Discord's consent page
   (implicit flow, `response_type=token`, scopes `identify email`).
2. Discord redirects back with an access token in the URL fragment.
   Beatnova verifies the state, immediately cleans the URL, and
   fetches your public profile from
   `https://discord.com/api/users/@me`.
3. Your name, avatar and email become a profile on this device. The
   access token is used once and never stored. Nothing is sent to any
   Beatnova server — there isn't one.

## Desktop (Tauri)

Device profiles work fully in the desktop app, offline, with no setup.

Discord sign-in also works on desktop, with one extra step, because
Discord cannot redirect back into the app window:

1. Click **Continue with Discord**. Sign-in opens in your system
   browser (if it does not, Beatnova shows the link to copy).
2. Approve on Discord. The browser lands on `http://127.0.0.1:5173/`
   with the token in the address — the page itself may not load,
   that is fine, nothing needs to be listening there.
3. Copy the **whole address** from the browser's address bar, paste
   it into Beatnova's "Sign-in link" field, and click
   **Finish sign-in**. The state check still applies, and the token
   is used once to load your profile, then discarded.

For this the redirect URI `http://127.0.0.1:5173/` must be registered
in the Discord application (it is, for the official Beatnova app).

## Using your own Discord application (forks)

1. Go to <https://discord.com/developers/applications> → **New Application**.
2. Open **OAuth2** in the left sidebar.
3. Add redirect: `http://127.0.0.1:5173/`
   (and your deployed URL, exact match).
4. Copy the **Client ID** and set it at build time as
   `VITE_DISCORD_CLIENT_ID` (in `.env`, or as a GitHub Actions
   repository variable). It overrides the baked-in default.
   Never put a client secret in `.env` files that ship to a browser.

## Privacy notes

- The access token is discarded as soon as your profile has loaded.
- Beatnova requests the minimum scopes needed to show your name,
  avatar, and email. It cannot post, message, or read your library.
- Revoke anytime: Discord → Settings → Authorized Apps.
