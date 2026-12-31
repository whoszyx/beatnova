// The way in: Continue with Discord, or pick/make a profile on this
// device. Discord is the only OAuth provider (docs/auth.md).

import { esc } from '../ui/html.js';
import { icon, logo } from '../ui/icons.js';
import { PROFILE_SHADES, profileShade, shadeInk } from '../profiles.js';
import { GENRES } from '../catalog.js';

export function avatar(profile, cls = '') {
  const initial = esc((profile.name || '?').trim().charAt(0).toUpperCase());
  return `<span class="avatar ${cls}" style="--c:${profileShade(profile.color)};--c-ink:${shadeInk(profile.color)}">${initial}${profile.avatarUrl ? `<img src="${esc(profile.avatarUrl)}" alt="" referrerpolicy="no-referrer" />` : ''}</span>`;
}

const oauth = (providers, state, isDesktop) => (providers.length ? `
  <div class="oauth">${providers.map((p) => `<button type="button" class="btn wide" data-act="oauth" data-value="${p}">Continue with Discord</button>`).join('')}</div>
  ${isDesktop && state.authDesktop ? `
  <form data-submit="oauth-paste">
    <p class="note">Sign-in opened in your browser. After you approve, the browser lands on a 127.0.0.1 page that may not load — copy the whole address from the address bar and paste it here. If the browser did not open, copy this link into it first:</p>
    <p class="note"><span class="auth-url">${esc(state.authUrl)}</span></p>
    <label class="field"><span>Sign-in link</span>
      <input name="link" autocomplete="off" placeholder="http://127.0.0.1:5173/#access_token=..." /></label>
    <button class="btn btn-primary wide">Finish sign-in</button>
  </form>` : ''}
  <div class="or">or make a profile on this device</div>` : '');

const picker = (profiles) => `
  <h1>Who’s listening?</h1>
  <div class="people">${profiles.list.map((p) => `
    <button data-act="pick-profile" data-id="${esc(p.id)}">${avatar(p, 'xl')}<span>${esc(p.name)}</span></button>`).join('')}
    <button data-act="new-profile"><span class="avatar xl add">${icon('plus', 34)}</span><span>Add profile</span></button></div>`;

const create = (profiles, providers, state, isDesktop) => `
  <h1>${profiles.list.length ? 'New profile' : 'Start listening'}</h1>
  <p class="lead">Your likes and playlists stay on this device. No password, no email.</p>
  ${oauth(providers, state, isDesktop)}
  <form data-submit="create-profile" novalidate>
    <label class="field"><span>What should we call you?</span>
      <input id="new-name" name="name" maxlength="40" autocomplete="nickname" placeholder="Your name" /></label>
    <p class="field-error" role="alert">${icon('alert', 18)}<span class="field-error-text"></span></p>
    <fieldset><legend>Your shade</legend><div class="colors">${PROFILE_SHADES.map((c, i) => `
      <label class="color" style="--c:${c}"><input type="radio" name="shade" value="${c}" ${i === profiles.list.length % PROFILE_SHADES.length ? 'checked' : ''} aria-label="Shade ${i + 1} of 6" /></label>`).join('')}</div></fieldset>
    <fieldset><legend>What do you listen to? <small>Optional</small></legend><div class="chips">${GENRES.slice(0, 12).map((g) => `
      <label class="chip"><input type="checkbox" name="genre" value="${g.id}" />${esc(g.title)}</label>`).join('')}</div></fieldset>
    <div class="auth-actions">${profiles.list.length ? '<button type="button" class="btn" data-act="cancel-profile">Back</button>' : ''}
      <button class="btn btn-primary wide">Start listening</button></div>
  </form>`;

export function auth({ profiles, state, authProviders, isDesktop }) {
  const creating = state.authCreate || !profiles.list.length;
  return `
    <div class="auth">
      <div class="auth-art" aria-hidden="true">${Array.from({ length: 13 }, (_, i) => `<i style="--h:${[34, 58, 44, 76, 62, 92, 70, 100, 66, 84, 50, 64, 38][i]}%;--d:${(i * 0.37) % 2.1}s"></i>`).join('')}</div>
      <main class="auth-panel"><div class="auth-inner">
        <div class="brand">${logo(36)}<b>Beatnova</b></div>
        ${state.authError ? `<p class="auth-error" role="alert">${icon('alert', 18)}<span>${esc(state.authError)}</span></p>` : ''}
        ${creating ? create(profiles, authProviders, state, isDesktop) : picker(profiles)}
      </div></main>
    </div>`;
}
