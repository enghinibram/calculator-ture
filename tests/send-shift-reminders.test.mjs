// Logica pură din supabase/functions/send-shift-reminders/index.ts (Edge Function Deno).
// Rulăm în node:vm doar secțiunea fără importuri/Deno (de la `type ShiftDay` până la
// „Funcție principală”), după ce eliminăm tipurile TypeScript cu stripTypeScriptTypes.
// Interogările Supabase, web-push și handler-ul HTTP NU pot fi rulate local.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(
  path.join(ROOT, 'supabase/functions/send-shift-reminders/index.ts'),
  'utf8'
);
const start = SRC.indexOf('type ShiftDay =');
const end = SRC.indexOf('// Funcție principală');
assert.ok(start > 0 && end > start, 'secțiunea pură nu a fost găsită în index.ts');
const SECTION = stripTypeScriptTypes(SRC.slice(start, end));

const ctx = {};
vm.createContext(ctx);
vm.runInContext(
  SECTION + '\n;globalThis.__x = { PATTERNS, getShiftDay, reminderBody, isPremiumNotExpired, GENERIC_ERROR };',
  ctx,
  { filename: 'send-shift-reminders#pure' }
);
const { PATTERNS, getShiftDay, reminderBody, isPremiumNotExpired, GENERIC_ERROR } = ctx.__x;

// Prima zi din pattern care are label-ul cerut, ca dată relativă la start.
function dayWithLabel(turaType, label) {
  const idx = PATTERNS[turaType].zile.findIndex(z => z.label === label);
  assert.ok(idx >= 0, `${turaType} nu are label ${label}`);
  const d = new Date(Date.UTC(2026, 0, 1 + idx));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

// ---------- A) P-2: textul după label ----------

test('P-2: tura A (după-amiază) nu mai spune „de noapte”', () => {
  const turaType = Object.keys(PATTERNS).find(k => PATTERNS[k].zile.some(z => z.label === 'A'));
  assert.ok(turaType, 'niciun pattern cu tura A');
  const day = getShiftDay(dayWithLabel(turaType, 'A'), turaType, '2026-01-01', null);
  assert.equal(day.label, 'A');
  assert.equal(day.type, 'noapte', 'A rămâne tip „noapte” în PATTERNS (C-10, în afara acestui PR)');
  const body = reminderBody(day, 14, 0);
  assert.equal(body, '⏰ Tura ta de după-amiază începe azi la 14:00.');
  assert.doesNotMatch(body, /noapte/);
});

test('P-2: fiecare label are textul lui', () => {
  const cases = [
    [{ type: 'zi', label: 'D' }, '⏰ Tura ta de dimineață începe azi la 06:00.'],
    [{ type: 'noapte', label: 'A' }, '⏰ Tura ta de după-amiază începe azi la 06:00.'],
    [{ type: 'noapte', label: 'N' }, '⏰ Tura ta de noapte începe azi la 06:00.'],
    [{ type: 'zi', label: 'Z' }, '⏰ Tura ta de zi începe azi la 06:00.'],
    [{ type: 'zi', label: '24' }, '⏰ Tura ta de 24h începe azi la 06:00.'],
  ];
  for (const [day, expected] of cases) assert.equal(reminderBody(day, 6, 0), expected, day.label);
});

test('P-2: fără label cunoscut se folosește tipul (zile custom)', () => {
  assert.equal(reminderBody({ type: 'zi', label: '' }, 7, 5), '⏰ Tura ta începe azi la 07:05.');
  assert.equal(reminderBody({ type: 'noapte', label: '?' }, 19, 0), '⏰ Tura ta de noapte începe azi la 19:00.');
});

test('getShiftDay: toate label-urile din PATTERNS au text dedicat', () => {
  const labels = new Set();
  for (const p of Object.values(PATTERNS)) for (const z of p.zile) if (z.type !== 'liber') labels.add(z.label);
  for (const l of labels) assert.match(reminderBody({ type: 'zi', label: l }, 8, 0), /Tura ta de /, `label ${l}`);
});

test('getShiftDay: custom → zi fără label / liber; pattern lipsă → null', () => {
  const today = { y: 2026, m: 11, d: 29 };
  assert.deepEqual({ ...getShiftDay(today, 'custom', null, new Set(['2026-11-29'])) }, { type: 'zi', label: '' });
  assert.equal(getShiftDay(today, 'custom', null, new Set()).type, 'liber');
  assert.equal(getShiftDay(today, 'custom', null, null).type, 'liber');
  assert.equal(getShiftDay(today, 'nu-exista', '2026-01-01', null), null);
  const anyType = Object.keys(PATTERNS)[0];
  assert.equal(getShiftDay(today, anyType, null, null), null);
});

// ---------- B) premium_expires ----------

const NOW = new Date('2026-11-29T12:00:00.000Z');

test('premium expirat → exclus', () => {
  assert.equal(isPremiumNotExpired({ premium_expires: '2026-11-29T11:59:59.000Z' }, NOW), false);
  assert.equal(isPremiumNotExpired({ premium_expires: '2026-01-01T00:00:00+00:00' }, NOW), false);
  assert.equal(isPremiumNotExpired({ premium_expires: NOW.toISOString() }, NOW), false, 'exact acum = expirat');
});

test('premium valabil → inclus', () => {
  assert.equal(isPremiumNotExpired({ premium_expires: '2026-11-29T12:00:01.000Z' }, NOW), true);
  assert.equal(isPremiumNotExpired({ premium_expires: '2027-11-29T00:00:00+00:00' }, NOW), true);
});

test('premium_expires gol → tratat ca expirat (exclus), ca în app.js', () => {
  assert.equal(isPremiumNotExpired({ premium_expires: null }, NOW), false);
  assert.equal(isPremiumNotExpired({ premium_expires: '' }, NOW), false);
  assert.equal(isPremiumNotExpired({}, NOW), false);
});

// ---------- D) erori generice ----------
// Verificare statică: handler-ul rulează doar în Deno, cu Supabase real.

test('răspunsurile de eroare nu expun err.message / error.message', () => {
  assert.equal(GENERIC_ERROR, 'Internal server error');
  assert.doesNotMatch(SRC, /error:\s*[\w$]+\.message/, 'un răspuns trimite mai departe .message');
  assert.doesNotMatch(SRC, /error:\s*\(err as Error\)\.message/);
});
