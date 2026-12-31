import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS, SETTINGS_KEY, THEME_COLORS, normalizeSettings, loadSettings,
  saveSettings, applySettings, resolveTheme, toggledTheme,
} from '../src/customize.js';
import { memoryStorage } from '../src/store.js';

test('normalizeSettings always returns a complete, valid object', () => {
  assert.deepEqual(normalizeSettings(null), { ...DEFAULT_SETTINGS });
  assert.deepEqual(
    normalizeSettings({ theme: 'neon', density: 'roomy', fade: 3, speed: 9, country: 'USA', sidebarCollapsed: 'yes' }),
    { ...DEFAULT_SETTINGS },
  );
  const custom = { theme: 'system', density: 'compact', sidebarCollapsed: true, motion: false, autoplay: false, discordRpc: true, fade: 4, speed: 1.25, country: 'fr' };
  assert.deepEqual(normalizeSettings(custom), custom);
});

test('old settings with an accent color and cover colors still load', () => {
  const old = normalizeSettings({ accent: 'green', glow: false, glass: 0.5, density: 'compact', sidebarCollapsed: true, theme: 'light' });
  assert.equal(old.theme, 'light');
  assert.equal(old.density, 'compact');
  assert.equal('accent' in old, false);
  assert.equal('glow' in old, false);
  assert.equal('glass' in old, false);
  const storage = memoryStorage();
  storage.setItem(SETTINGS_KEY, JSON.stringify({ accent: 'pink', glow: true, theme: 'system' }));
  assert.equal(loadSettings(storage).theme, 'system');
});

test('settings persist and reload; corrupt storage falls back to defaults', () => {
  const storage = memoryStorage();
  assert.deepEqual(loadSettings(storage), { ...DEFAULT_SETTINGS });
  const saved = saveSettings(storage, { theme: 'light', fade: 2 });
  assert.deepEqual(loadSettings(storage), saved);
  storage.setItem(SETTINGS_KEY, '{broken');
  assert.deepEqual(loadSettings(storage), { ...DEFAULT_SETTINGS });
});

test('theme switch: Black, White and Match device resolve and toggle', () => {
  assert.equal(resolveTheme('dark'), 'dark');
  assert.equal(resolveTheme('light'), 'light');
  assert.equal(resolveTheme('system', true), 'light');
  assert.equal(resolveTheme('system', false), 'dark');
  assert.equal(toggledTheme({ theme: 'dark' }), 'light');
  assert.equal(toggledTheme({ theme: 'light' }), 'dark');
  // From Match device, one click stores the opposite of what is shown.
  assert.equal(toggledTheme({ theme: 'system' }, true), 'dark');
  assert.equal(toggledTheme({ theme: 'system' }, false), 'light');
});

test('applySettings sets the CSS contract and theme-color, resolving system', () => {
  const meta = { attrs: {}, setAttribute(name, value) { this.attrs[name] = value; } };
  const rootEl = {
    dataset: {},
    ownerDocument: { querySelector: (sel) => (sel.includes('theme-color') ? meta : null) },
  };
  applySettings({ theme: 'system', density: 'compact', sidebarCollapsed: true }, rootEl, { prefersLight: true });
  assert.deepEqual(rootEl.dataset, { theme: 'light', density: 'compact', sidebar: 'collapsed', motion: 'on' });
  assert.equal(meta.attrs.content, THEME_COLORS.light);
  applySettings({}, rootEl);
  assert.equal(rootEl.dataset.theme, 'dark');
  assert.equal(meta.attrs.content, THEME_COLORS.dark);
  assert.equal(applySettings({ theme: 'light' }, null).theme, 'light');
});
