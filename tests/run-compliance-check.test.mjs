// Rulare: node --test tests/
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import handler from '../api/cron/run-compliance-check.js';

// Valori false, doar pentru teste.
const CRON_SECRET = 'test-vercel-cron-secret';
const SUPABASE_CRON_SECRET = 'test-supabase-cron-secret';

let savedEnv;
let savedFetch;
let fetchCalls;
let savedConsole;

beforeEach(() => {
  savedEnv = { ...process.env };
  savedFetch = globalThis.fetch;
  savedConsole = { error: console.error, log: console.log };
  console.error = () => {};
  console.log = () => {};
  delete process.env.CRON_SECRET;
  delete process.env.VERCEL_CRON_SECRET;
  delete process.env.SUPABASE_CRON_SECRET;
  fetchCalls = [];
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), init });
    return new Response(JSON.stringify({ success: true, flags_created: 0 }), { status: 200 });
  };
});

afterEach(() => {
  process.env = savedEnv;
  globalThis.fetch = savedFetch;
  console.error = savedConsole.error;
  console.log = savedConsole.log;
});

function mockReq(authorization) {
  return { method: 'GET', headers: authorization === undefined ? {} : { authorization } };
}

function mockRes() {
  return {
    statusCode: null,
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(obj) { this.body = obj; return this; },
  };
}

async function call(authorization) {
  const res = mockRes();
  await handler(mockReq(authorization), res);
  return res;
}

function setSecrets() {
  process.env.CRON_SECRET = CRON_SECRET;
  process.env.SUPABASE_CRON_SECRET = SUPABASE_CRON_SECRET;
}

test('CRON_SECRET lipsă: "Bearer undefined" e refuzat și Supabase nu e apelat', async () => {
  process.env.SUPABASE_CRON_SECRET = SUPABASE_CRON_SECRET;
  const res = await call('Bearer undefined');
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, { error: 'Internal server error' });
  assert.equal(fetchCalls.length, 0);
});

test('CRON_SECRET gol: "Bearer " e refuzat', async () => {
  process.env.CRON_SECRET = '';
  process.env.SUPABASE_CRON_SECRET = SUPABASE_CRON_SECRET;
  const res = await call('Bearer ');
  assert.equal(res.statusCode, 500);
  assert.equal(fetchCalls.length, 0);
});

test('doar vechiul VERCEL_CRON_SECRET setat: tot refuzat', async () => {
  process.env.VERCEL_CRON_SECRET = CRON_SECRET;
  process.env.SUPABASE_CRON_SECRET = SUPABASE_CRON_SECRET;
  const res = await call(`Bearer ${CRON_SECRET}`);
  assert.equal(res.statusCode, 500);
  assert.equal(fetchCalls.length, 0);
});

test('secret greșit → 401', async () => {
  setSecrets();
  const res = await call('Bearer wrong-secret');
  assert.equal(res.statusCode, 401);
  assert.equal(fetchCalls.length, 0);
});

test('fără header Authorization → 401', async () => {
  setSecrets();
  const res = await call(undefined);
  assert.equal(res.statusCode, 401);
  assert.equal(fetchCalls.length, 0);
});

test('"Bearer undefined" cu secretul setat → 401', async () => {
  setSecrets();
  const res = await call('Bearer undefined');
  assert.equal(res.statusCode, 401);
});

test('secret corect → apelează validate-compliance cu SUPABASE_CRON_SECRET și răspunde 200', async () => {
  setSecrets();
  const res = await call(`Bearer ${CRON_SECRET}`);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { success: true, flags_created: 0 });
  assert.equal(fetchCalls.length, 1);
  assert.match(fetchCalls[0].url, /\/functions\/v1\/validate-compliance$/);
  assert.equal(fetchCalls[0].init.headers.Authorization, `Bearer ${SUPABASE_CRON_SECRET}`);
});

test('secret corect, dar SUPABASE_CRON_SECRET lipsă → 500 fără apel', async () => {
  process.env.CRON_SECRET = CRON_SECRET;
  const res = await call(`Bearer ${CRON_SECRET}`);
  assert.equal(res.statusCode, 500);
  assert.equal(fetchCalls.length, 0);
});

test('Supabase răspunde cu eroare → 502 generic, fără detalii', async () => {
  setSecrets();
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ success: false, error: 'detaliu intern' }), { status: 500 });
  const res = await call(`Bearer ${CRON_SECRET}`);
  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, { error: 'Compliance check failed' });
});

test('fetch aruncă → 500 generic, fără mesajul erorii', async () => {
  setSecrets();
  globalThis.fetch = async () => { throw new Error('detaliu intern de rețea'); };
  const res = await call(`Bearer ${CRON_SECRET}`);
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, { error: 'Internal server error' });
});
