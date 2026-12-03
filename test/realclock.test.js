// -----------------------------------------------------------------------------
// The real clock against the simulated Dashboard: the period of the reads
// measured (20 times faster, wide margins: a timer is late under load, never
// early), and nothing sent after the shutdown. The app is stopped in t.after.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { MerakiApp } from '../src/app.js';
import { registerHandlers } from '../src/handlers.js';
import { memoryStore } from '../src/store.js';
import { measurePeriod, realClock, spyOn } from './kit/clock.mjs';
import { KEY, fakeMeraki } from './helpers/fakeMeraki.js';
import { allCreated, waitFor, within } from './helpers/setup.js';

async function start(t, { speed = 20, config = {} } = {}) {
  const mk = await fakeMeraki();
  t.after(() => mk.close());
  const clock = realClock({ speed });
  t.after(() => clock.close());
  const raw = { api_key: KEY, poll_interval: 60, ...config };
  const gladys = createFakeGladys({ config: raw, devices: allCreated() });
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const app = new MerakiApp({
    gladys,
    logger,
    store: memoryStore(),
    now: clock.now,
    mono: clock.monotonic,
    timers: clock.timers,
    base: mk.base,
  });
  registerHandlers(gladys, app, logger);
  t.after(() => app.shutdown());
  return { mk, clock, gladys, app };
}

test('real clock x20: the reads come at the interval (60 s), measured', async (t) => {
  const { clock, gladys, app } = await start(t);
  const spy = spyOn(app, 'readCycle', clock);
  t.after(() => spy.restore());
  await within(gladys.connect(), 'connect');
  const gaps = await measurePeriod(spy, { count: 4, period: 60_000 });
  assert.equal(gaps.length, 3);
});

test('real clock: requests 250 ms apart at least (measured on the server)', async (t) => {
  const { mk, gladys, app } = await start(t, { speed: 1 });
  await within(gladys.connect(), 'connect');
  await waitFor(() => app.online && !app.reading, 'online', 8000);
  const at = mk.requests.map((r) => r.at);
  assert.equal(at.length, 5);
  for (let i = 1; i < at.length; i += 1)
    assert.ok(at[i] - at[i - 1] >= 240, `gap ${at[i] - at[i - 1]}`);
});

test('real clock: shutdown leaves no timer: no request after it', async (t) => {
  const { mk, gladys, app } = await start(t);
  await within(gladys.connect(), 'connect');
  await waitFor(() => app.online, 'online', 6000);
  await app.shutdown();
  const asked = mk.requests.length;
  await new Promise((r) => setTimeout(r, 4000));
  assert.equal(mk.requests.length, asked);
});
