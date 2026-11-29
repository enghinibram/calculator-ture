// Orele lunii și dublele (computeMonth / recalc din app.js).
// app.js amestecă DOM și logică, deci nu se poate importa: încărcăm în node:vm doar funcțiile
// de mai jos, extrase după nume din app.js (codul real, nu o copie), plus year-config.js.
// recalc() rulează cu un DOM minim simulat, ca să verificăm exact cifrele afișate pe ecran.
//
// Regula testată: o dublă de N ore adaugă N ore la orele pontate (și la „ore extra”),
// atât pe o zi liberă, cât și peste o tură (12h tură + 12h dublă = 24h lucrate),
// la fel ca exportul .ics, care pune tura și dubla ca evenimente separate.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const YEAR_CONFIG = fs.readFileSync(path.join(ROOT, 'year-config.js'), 'utf8');

// Textul unei declarații de la `start` până la acolada ei de închidere
function extract(start) {
  const i = APP.indexOf(start);
  assert.ok(i >= 0, `nu am găsit în app.js: ${start}`);
  let depth = 0;
  for (let j = APP.indexOf('{', i); j < APP.length; j++) {
    if (APP[j] === '{') depth++;
    else if (APP[j] === '}' && --depth === 0) return APP.slice(i, APP[j + 1] === ';' ? j + 2 : j + 1);
  }
  throw new Error(`acoladă neînchisă: ${start}`);
}

const FUNCTIONS = ['dayKey', 'dayDiff', 'getPattern', 'getShift', 'getOrePerZi', 'isCustomMode',
  'getCustomOre', 'getDoubleOre', 'defaultDoubleTip', 'getDoubleTip', 'setDouble', 'isWorkedDay',
  'classifyDay', 'computeMonth', 'buildIcsEvents', 'recalc'];
const CODE = [
  extract('const PATTERNS = {'),
  APP.match(/^const DOUBLE_ORE_DEFAULT = .*$/m)[0],
  APP.match(/^const pad2 = .*$/m)[0],
  ...FUNCTIONS.map(n => extract(`function ${n}(`)),
].join('\n\n');

const PATTERN = '12/24-12/48';
const START = [2026, 10, 2];        // 2 nov 2026: 2 = Z, 3 = N, 4 și 5 = libere, 6 = Z …
const NOV = [2026, 10];             // noiembrie 2026, norma 160 h
const FREE_DAY = [2026, 10, 4];
const WORKED_DAY = [2026, 10, 2];

function setup({ pattern = PATTERN, start = START, payPerShift = 300 } = {}) {
  const screen = {};
  const el = id => {
    if (id === 'tura-type') return { value: pattern };
    return (screen[id] ??= { textContent: '', style: {} });
  };
  const ctx = {
    document: { getElementById: el },
    coDays: new Set(), cmDays: new Set(), customDays: new Set(), doubleDays: {},
    startDate: new Date(...start), payPerShift, doubleMultiplier: 2,
    icsSettings: { includeLeave: false },
    viewYear: NOV[0], viewMonth: NOV[1],
    calculFacutTrimis: true,
    // restul lui recalc() desenează alte părți ale paginii; aici nu contează
    renderSalariu() {}, isIcsPanelOpen: () => false, prepareIcs() {}, updateCoBadge() {}, renderCal() {},
  };
  vm.createContext(ctx);
  vm.runInContext(YEAR_CONFIG, ctx, { filename: 'year-config.js' });
  vm.runInContext(CODE, ctx, { filename: 'app.js#compute-month' });

  const key = ([y, m, d]) => `${y}-${m + 1}-${d}`;
  return {
    ctx,
    double: (day, ore) => ctx.setDouble(key(day), new Date(...day), ore),
    co: day => ctx.coDays.add(key(day)),
    month: () => ctx.computeMonth(...NOV),
    // Cifrele afișate de recalc(): ore pontate, normă, ore extra
    shown: () => {
      ctx.recalc();
      return {
        pontat: Number(screen['ore-lucrate'].textContent),
        norma: Number(screen['norma'].textContent),
        extra: screen['ore-extra'].textContent,
      };
    },
  };
}

test('1. fără duble: 180 h pontate, norma 160, +20', () => {
  const s = setup();
  assert.deepEqual(s.shown(), { pontat: 180, norma: 160, extra: '+20' });
  const m = s.month();
  assert.equal(m.tureNormale, 15);
  assert.equal(m.duble, 0);
  assert.equal(m.oreSuplDuble, 0);
});

test('2. dublă de 12 h pe zi liberă: 192 h, +32', () => {
  const s = setup();
  s.double(FREE_DAY, 12);
  assert.deepEqual(s.shown(), { pontat: 192, norma: 160, extra: '+32' });
  const m = s.month();
  assert.equal(m.orePontate, 192);
  assert.equal(m.duble, 1);
  assert.equal(m.tureNormale, 15);
  assert.equal(m.zileLucrate, 16);
});

test('3. dublă de 12 h peste o tură de 12 h: 24 h lucrate în acea zi → 192 h, +32', () => {
  const s = setup();
  s.double(WORKED_DAY, 12);
  assert.deepEqual(s.shown(), { pontat: 192, norma: 160, extra: '+32' });
  const m = s.month();
  assert.equal(m.orePontate, 192);
  assert.equal(m.duble, 1);
  assert.equal(m.tureNormale, 14);  // tura zilei e plătită ca dublă, dar orele ei rămân în pontaj
  assert.equal(m.zileLucrate, 15);  // ziua se numără o singură dată
});

test('4. ambele duble (cazul din audit): 204 h, +44', () => {
  const s = setup();
  s.double(FREE_DAY, 12);
  s.double(WORKED_DAY, 12);
  assert.deepEqual(s.shown(), { pontat: 204, norma: 160, extra: '+44' });
  const m = s.month();
  assert.equal(m.oreSuplDuble, 24);
  assert.equal(m.duble, 2);
});

test('5. dubla adaugă exact orele introduse (8 h → +8)', () => {
  const s = setup();
  s.double(FREE_DAY, 8);
  assert.deepEqual(s.shown(), { pontat: 188, norma: 160, extra: '+28' });
});

test('6. formatul vechi al dublei (număr) se numără la fel ca { ore, tip }', () => {
  const nou = setup();
  nou.double(FREE_DAY, 12);
  const vechi = setup();
  vechi.ctx.doubleDays['2026-11-4'] = 12;
  assert.deepEqual(vechi.shown(), nou.shown());
  assert.equal(vechi.month().orePontate, 192);
});

test('7. dubla pe o zi de CO nu se ia în calcul', () => {
  const doarCo = setup();
  doarCo.co(FREE_DAY);
  const coSiDubla = setup();
  coSiDubla.co(FREE_DAY);
  coSiDubla.double(FREE_DAY, 12);
  const m = coSiDubla.month();
  assert.equal(m.duble, 0);
  assert.equal(m.oreSuplDuble, 0);
  // Comparăm cu aceeași zi de CO fără dublă: dubla nu adaugă nimic.
  // (Câte ore primește CO pe o zi liberă e altă problemă, C-5 în audit; nu o fixăm aici.)
  assert.deepEqual(coSiDubla.shown(), doarCo.shown());
});

test('8. exportul .ics și orele pontate au același total (fără CO/CM)', () => {
  const s = setup();
  s.double(FREE_DAY, 12);
  s.double(WORKED_DAY, 12);
  s.double([2026, 10, 7], 8); // peste o tură de noapte
  const m = s.month();
  const minute = s.ctx.buildIcsEvents(...NOV, 1)
    .filter(e => !e.allDay)
    .reduce((sum, e) => sum + e.durMin, 0);
  assert.equal(minute / 60, m.orePontate - m.oreCo - m.oreCm);
});

test('9. salariul pe ture rămâne neschimbat de acest fix', () => {
  // ATENȚIE: valorile de mai jos doar FIXEAZĂ comportamentul ACTUAL al plății
  // (tură normală = payPerShift, dublă = payPerShift × doubleMultiplier, indiferent de ore).
  // NU au fost verificate ca fiind corecte. Rămâne de decis cum se plătește o dublă
  // peste tură (acum orele în plus primesc efectiv 100%, pe zi liberă 200%) și o dublă
  // mai scurtă decât o tură. Când se decide, testul acesta se actualizează.
  const baza = setup();
  assert.equal(baza.month().salariu, 4500);  // 15 × 300

  const liber = setup();
  liber.double(FREE_DAY, 12);
  assert.equal(liber.month().salariu, 5100); // 15 × 300 + 300 × 2

  const pesteTura = setup();
  pesteTura.double(WORKED_DAY, 12);
  assert.equal(pesteTura.month().salariu, 4800); // 14 × 300 + 300 × 2
});
