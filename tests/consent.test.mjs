// Acordul pentru emailuri (pop-up-ul de după calcul și cel de export PDF) și setările de cookies.
// Rulăm în node:vm doar secțiunile relevante din app.js și scriptul de consimțământ din index.html,
// cu un DOM minim simulat (aceeași abordare ca banner-2027.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const PRIVACY = fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8');

function section(startMarker, endMarker) {
  const start = APP.indexOf(startMarker);
  const end = APP.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `secțiunea „${startMarker}” nu a fost găsită în app.js`);
  return APP.slice(start, end);
}
const PDF_SECTION = section('// ===== PDF FREEMIUM =====', '// ===== Email Capture');
const EMAIL_SECTION = section('// ===== Email Capture', '// ===== Event Listeners =====');

function fakeStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k),
  };
}

function el(extra = {}) {
  return {
    value: '', checked: false, textContent: '', disabled: false,
    style: { display: 'none' },
    classList: { add() {}, remove() {} },
    ...extra,
  };
}

// Client Supabase simulat: reține fiecare apel insert/upsert, întoarce eroarea cerută
function fakeSb(error = null) {
  const calls = [];
  return {
    calls,
    from: table => ({
      insert: async row => { calls.push({ table, op: 'insert', row }); return { error }; },
      upsert: async (row, opts) => { calls.push({ table, op: 'upsert', row, opts }); return { error }; },
    }),
  };
}

// ---------------------------------------------------------------------------
// Pop-up-ul de după calcul (email_leads)
// ---------------------------------------------------------------------------
function setupEmailCapture({ email = 'ana@example.com', consent = false, error = null } = {}) {
  const els = {
    'email-capture-input': el({ value: email }),
    'email-capture-error': el(),
    'email-capture-consent': el({ checked: consent }),
    'email-capture-body': el({ style: { display: 'block' } }),
    'email-capture-success': el(),
    'email-capture-card': el(),
  };
  const btn = el();
  const events = [];
  const sb = fakeSb(error);
  const ctx = {
    document: {
      getElementById: id => els[id] || null,
      querySelector: () => btn,
    },
    localStorage: fakeStorage(),
    sb,
    console: { error() {} },
    setTimeout: () => 0,
    requestAnimationFrame: () => 0,
    gtag: (...a) => events.push(a),
  };
  vm.createContext(ctx);
  ctx.window = ctx;
  vm.runInContext(EMAIL_SECTION, ctx, { filename: 'app.js#email-capture' });
  const sentLasat = () => events.filter(e => e[0] === 'event' && e[1] === 'email_lasat').length;
  return { ctx, els, sb, sentLasat, submit: () => vm.runInContext('submitEmailCapture()', ctx) };
}

test('email capture: căsuța nebifată → nimic salvat, eroare afișată, fără email_lasat', async () => {
  const t = setupEmailCapture({ consent: false });
  await t.submit();
  assert.equal(t.sb.calls.length, 0);
  assert.equal(t.els['email-capture-error'].style.display, 'block');
  assert.equal(t.els['email-capture-error'].textContent, 'Bifează acordul ca să te putem anunța.');
  assert.equal(t.sentLasat(), 0);
  assert.equal(t.els['email-capture-success'].style.display, 'none');
});

test('email capture: căsuța bifată → un singur insert în email_leads cu source popup_calculator', async () => {
  const t = setupEmailCapture({ consent: true });
  await t.submit();
  assert.equal(t.sb.calls.length, 1);
  assert.equal(t.sb.calls[0].table, 'email_leads');
  assert.equal(t.sb.calls[0].op, 'insert');
  assert.equal(t.sb.calls[0].row.email, 'ana@example.com');
  assert.equal(t.sb.calls[0].row.source, 'popup_calculator');
  assert.equal(t.sentLasat(), 1);
  assert.equal(t.els['email-capture-error'].style.display, 'none');
});

test('email capture: salvarea eșuează → email_lasat NU se trimite', async () => {
  const t = setupEmailCapture({ consent: true, error: { code: '42501' } });
  await t.submit();
  assert.equal(t.sb.calls.length, 1);
  assert.equal(t.sentLasat(), 0);
});

test('email capture: email invalid → nimic salvat, chiar cu căsuța bifată', async () => {
  const t = setupEmailCapture({ email: 'nu-e-email', consent: true });
  await t.submit();
  assert.equal(t.sb.calls.length, 0);
  assert.equal(t.sentLasat(), 0);
});

// ---------------------------------------------------------------------------
// Pop-up-ul de export PDF (pdf_subscribers)
// ---------------------------------------------------------------------------
function setupPdf({ consent = false, error = null, throws = false } = {}) {
  const els = {
    'pdf-email-input': el({ value: 'ion@example.com' }),
    'pdf-modal-error': el(),
    'pdf-news-consent': el({ checked: consent }),
    'pdf-modal': el({ style: { display: 'flex' } }),
  };
  const sb = fakeSb(error);
  if (throws) {
    // eroare de rețea: insert-ul aruncă în loc să întoarcă { error }
    sb.from = table => ({
      insert: async row => { sb.calls.push({ table, op: 'insert', row }); throw new TypeError('Failed to fetch'); },
      upsert: async (row, opts) => { sb.calls.push({ table, op: 'upsert', row, opts }); throw new TypeError('Failed to fetch'); },
    });
  }
  const logged = [];
  const ctx = {
    document: { getElementById: id => els[id] || null },
    localStorage: fakeStorage(),
    sb,
    currentUser: null,
    console: { error: (...a) => logged.push(a) },
  };
  vm.createContext(ctx);
  ctx.window = ctx;
  vm.runInContext(PDF_SECTION, ctx, { filename: 'app.js#pdf' });
  let exports = 0;
  ctx.generateAndDownloadPdf = () => { exports++; }; // fără print real
  return {
    ctx, els, sb, logged,
    exports: () => exports,
    confirm: () => vm.runInContext('confirmPdfEmail()', ctx),
  };
}

test('PDF: căsuța nebifată → exportul rulează, emailul e în localStorage, Supabase NU e apelat', async () => {
  const t = setupPdf({ consent: false });
  await t.confirm();
  assert.equal(t.exports(), 1);
  assert.equal(t.ctx.localStorage.getItem('ture-pdf-email'), 'ion@example.com');
  assert.ok(t.ctx.localStorage.getItem('ture-pdf-date'));
  assert.equal(t.sb.calls.length, 0);
  assert.equal(t.els['pdf-modal'].style.display, 'none');
  // perioada gratuită funcționează ca înainte
  assert.equal(vm.runInContext('canExportPdfFree()', t.ctx), true);
});

test('PDF: căsuța bifată → un singur insert (nu upsert) în pdf_subscribers, aceleași câmpuri, exportul rulează', async () => {
  const t = setupPdf({ consent: true });
  await t.confirm();
  assert.equal(t.sb.calls.length, 1);
  assert.equal(t.sb.calls[0].table, 'pdf_subscribers');
  assert.equal(t.sb.calls[0].op, 'insert');
  assert.deepEqual(Object.keys(t.sb.calls[0].row).sort(), ['email', 'registered_at']);
  assert.equal(t.sb.calls[0].row.email, 'ion@example.com');
  assert.ok(!Number.isNaN(Date.parse(t.sb.calls[0].row.registered_at)));
  assert.equal(t.exports(), 1);
  assert.equal(t.ctx.localStorage.getItem('ture-pdf-email'), 'ion@example.com');
  assert.equal(t.logged.length, 0);
});

test('PDF: duplicat (23505) → tratat ca succes, fără log de eroare, exportul rulează', async () => {
  const t = setupPdf({ consent: true, error: { code: '23505' } });
  await t.confirm();
  assert.equal(t.sb.calls.length, 1);
  assert.equal(t.sb.calls[0].op, 'insert');
  assert.equal(t.logged.length, 0);
  assert.equal(t.exports(), 1);
});

test('PDF: altă eroare Supabase → logată, fără excepție, exportul rulează', async () => {
  const t = setupPdf({ consent: true, error: { code: '42501', message: 'permission denied' } });
  await t.confirm();
  assert.equal(t.logged.length, 1);
  assert.equal(t.exports(), 1);
  assert.equal(t.els['pdf-modal'].style.display, 'none');
  assert.equal(t.ctx.localStorage.getItem('ture-pdf-email'), 'ion@example.com');
});

test('PDF: eroare de rețea (insert aruncă) → logată, fără excepție, exportul rulează', async () => {
  const t = setupPdf({ consent: true, throws: true });
  await t.confirm();
  assert.equal(t.logged.length, 1);
  assert.equal(t.exports(), 1);
});

test('app.js: pdf_subscribers nu mai folosește upsert', () => {
  assert.ok(!/from\('pdf_subscribers'\)\s*\.upsert/.test(APP));
});

// ---------------------------------------------------------------------------
// Scriptul de consimțământ cookies din index.html
// ---------------------------------------------------------------------------
const COOKIE_SCRIPT = (() => {
  const m = INDEX.match(/<script>([\s\S]*?function acceptCookies[\s\S]*?)<\/script>/);
  assert.ok(m, 'scriptul de consimțământ nu a fost găsit în index.html');
  return m[1];
})();

function setupCookies({ consent = null, hostname = 'app.calculatorture.ro' } = {}) {
  const banner = el();
  const scripts = [];
  const cookieWrites = [];
  let reloads = 0;
  const document = {
    getElementById: id => (id === 'cookie-banner' ? banner : null),
    createElement: () => ({}),
    head: { appendChild: s => scripts.push(s) },
  };
  Object.defineProperty(document, 'cookie', {
    get: () => '',
    set: v => cookieWrites.push(v),
  });
  const ctx = {
    document,
    localStorage: fakeStorage(consent ? { cookie_consent: consent } : {}),
    location: { hostname, reload: () => { reloads++; } },
    Date,
  };
  vm.createContext(ctx);
  ctx.window = ctx;
  vm.runInContext(COOKIE_SCRIPT, ctx, { filename: 'index.html#cookie-consent' });
  const gaScripts = () => scripts.filter(s => String(s.src).includes('googletagmanager.com/gtag/js')).length;
  return {
    ctx, banner, cookieWrites, gaScripts,
    reloads: () => reloads,
    run: code => vm.runInContext(code, ctx),
  };
}

test('cookies: fără alegere → bannerul apare, GA nu se încarcă', () => {
  const t = setupCookies();
  assert.equal(t.banner.style.display, 'flex');
  assert.equal(t.gaScripts(), 0);
});

test('cookies: accept → un singur script GA', () => {
  const t = setupCookies();
  t.run('acceptCookies()');
  assert.equal(t.gaScripts(), 1);
  assert.equal(t.ctx.localStorage.getItem('cookie_consent'), 'accepted');
  assert.equal(t.banner.style.display, 'none');
});

test('cookies: accept de două ori → tot un singur script GA', () => {
  const t = setupCookies();
  t.run('acceptCookies()');
  t.run('openCookieSettings()');
  t.run('acceptCookies()');
  assert.equal(t.gaScripts(), 1);
});

test('cookies: acceptat la o vizită anterioară, apoi accept din setări → tot un singur script GA', () => {
  const t = setupCookies({ consent: 'accepted' });
  assert.equal(t.gaScripts(), 1);
  t.run('openCookieSettings()');
  t.run('acceptCookies()');
  assert.equal(t.gaScripts(), 1);
});

test('cookies: accept apoi refuz → flag GA, cookie-uri expirate (inclusiv .calculatorture.ro), o reîncărcare', () => {
  const t = setupCookies();
  t.run('acceptCookies()');
  t.run('openCookieSettings()');
  t.run('rejectCookies()');
  assert.equal(t.ctx['ga-disable-G-G2M9C9JKJE'], true);
  assert.equal(t.ctx.localStorage.getItem('cookie_consent'), 'rejected');
  assert.equal(t.reloads(), 1);
  for (const name of ['_ga', '_ga_G2M9C9JKJE']) {
    const writes = t.cookieWrites.filter(w => w.startsWith(name + '='));
    assert.ok(writes.length > 0, `nicio ștergere pentru ${name}`);
    assert.ok(writes.every(w => /expires=Thu, 01 Jan 1970/.test(w) && /path=\//.test(w)));
    assert.ok(writes.some(w => !/domain=/.test(w)), `${name}: lipsește varianta fără domain (host)`);
    assert.ok(writes.some(w => /domain=app\.calculatorture\.ro(;|$)/.test(w)), `${name}: lipsește app.calculatorture.ro`);
    assert.ok(writes.some(w => /domain=\.calculatorture\.ro(;|$)/.test(w)), `${name}: lipsește .calculatorture.ro`);
  }
  // _ga= nu trebuie să prindă din greșeală doar _ga_… (și invers)
  assert.ok(t.cookieWrites.some(w => w.startsWith('_ga=;')));
});

test('cookies: refuz fără accept anterior → fără reîncărcare, fără ștergeri, fără flag', () => {
  const t = setupCookies();
  t.run('rejectCookies()');
  assert.equal(t.reloads(), 0);
  assert.equal(t.cookieWrites.length, 0);
  assert.equal(t.ctx['ga-disable-G-G2M9C9JKJE'], undefined);
  assert.equal(t.ctx.localStorage.getItem('cookie_consent'), 'rejected');
  assert.equal(t.banner.style.display, 'none');
});

test('cookies: refuz de două ori → o singură reîncărcare (a doua oară nu mai era acceptat)', () => {
  const t = setupCookies({ consent: 'accepted' });
  t.run('rejectCookies()');
  t.run('openCookieSettings()');
  t.run('rejectCookies()');
  assert.equal(t.reloads(), 1);
});

test('cookies: openCookieSettings arată bannerul după o alegere', () => {
  const t = setupCookies({ consent: 'rejected' });
  assert.equal(t.banner.style.display, 'none');
  t.run('openCookieSettings()');
  assert.equal(t.banner.style.display, 'flex');
});

test('subsolul are linkul „Setări cookies” care apelează openCookieSettings()', () => {
  assert.match(INDEX, /onclick="openCookieSettings\(\); return false;"[^>]*>Setări cookies<\/a>/);
});

// ---------------------------------------------------------------------------
// Texte care nu trebuie să revină
// ---------------------------------------------------------------------------
test('index.html: bannerul nu mai spune „Nu stocăm date personale”', () => {
  assert.ok(!INDEX.includes('Nu stocăm date personale'));
});

test('privacy.html: fraza „adăugăm una” a dispărut', () => {
  assert.ok(!PRIVACY.includes('adăugăm una'));
});

test('privacy.html: listele de email nu mai promit remindere', () => {
  assert.ok(!PRIVACY.includes('noutăți și remindere'));
  assert.ok(!PRIVACY.includes('și despre remindere'));
});

test('index.html: pop-up-ul de email nu mai promite remindere', () => {
  assert.ok(!/reminderele înainte de tură când le lansăm/.test(INDEX));
});
