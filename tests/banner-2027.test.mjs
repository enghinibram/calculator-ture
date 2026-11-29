// Evenimentul GA4 „banner_2027_afisat” (secțiunea „Anunț 2027” din app.js).
// Rulăm doar acea secțiune în node:vm, cu un DOM minim simulat, ca să verificăm că evenimentul
// se trimite o singură dată și că markerul din sessionStorage se scrie doar când gtag există.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const EXPIRES_LINE = APP.match(/^const BANNER_2027_EXPIRES = .*$/m)[0];
const start = APP.indexOf('// ===== Anunț 2027 =====');
const end = APP.indexOf('function initPremiumBanner');
assert.ok(start > 0 && end > start, 'secțiunea „Anunț 2027” nu a fost găsită în app.js');
const SECTION = EXPIRES_LINE + '\n' + APP.slice(start, end);

const SESSION_KEY = 'banner_2027_afisat';

function fakeStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
}

function setup({ withGtag = true, now = '2026-11-29T12:00:00', dismissed = false } = {}) {
  const banner = { style: { display: 'none', visibility: '' }, classList: { contains: () => false } };
  banner.getClientRects = () => (banner.style.display === 'none' ? [] : [{}]);
  const events = [];
  const fixedNow = new Date(now).getTime();
  class FixedDate extends Date {
    constructor(...a) { super(...(a.length ? a : [fixedNow])); }
  }
  const ctx = {
    Date: FixedDate,
    document: { getElementById: id => (id === 'banner-2027' ? banner : null) },
    getComputedStyle: el => el.style,
    sessionStorage: fakeStorage(),
    localStorage: fakeStorage(dismissed ? { banner_2027_dismissed: '1' } : {}),
  };
  vm.createContext(ctx);
  ctx.window = ctx;
  if (withGtag) ctx.gtag = (...args) => events.push(args);
  vm.runInContext(SECTION, ctx, { filename: 'app.js#anunt-2027' });
  const sent = () => events.filter(e => e[0] === 'event' && e[1] === 'banner_2027_afisat').length;
  return { ctx, banner, events, sent, update: () => vm.runInContext('updateBanner2027()', ctx) };
}

test('gtag există și bannerul e vizibil: evenimentul se trimite o dată și markerul e scris', () => {
  const t = setup();
  t.update();
  assert.equal(t.banner.style.display, 'flex');
  assert.equal(t.sent(), 1);
  assert.equal(t.ctx.sessionStorage.getItem(SESSION_KEY), '1');
});

test('gtag lipsește: nu se trimite nimic și markerul NU e scris', () => {
  const t = setup({ withGtag: false });
  t.update();
  assert.equal(t.banner.style.display, 'flex');
  assert.equal(t.sent(), 0);
  assert.equal(t.ctx.sessionStorage.getItem(SESSION_KEY), null);
  assert.equal(vm.runInContext('banner2027TrackedHere', t.ctx), false);
  // după consimțământ (gtag definit), următorul updateBanner2027() îl poate trimite
  t.ctx.gtag = (...args) => t.events.push(args);
  t.update();
  assert.equal(t.sent(), 1);
});

test('apeluri repetate: evenimentul se trimite o singură dată', () => {
  const t = setup();
  t.update();
  t.update();
  t.update();
  vm.runInContext('trackBanner2027Shown()', t.ctx);
  assert.equal(t.sent(), 1);
});

test('banner închis anterior sau expirat: nu se trimite nimic', () => {
  for (const opts of [{ dismissed: true }, { now: '2027-03-02T12:00:00' }]) {
    const t = setup(opts);
    t.update();
    assert.equal(t.banner.style.display, 'none', JSON.stringify(opts));
    assert.equal(t.sent(), 0, JSON.stringify(opts));
    assert.equal(t.ctx.sessionStorage.getItem(SESSION_KEY), null, JSON.stringify(opts));
  }
});
