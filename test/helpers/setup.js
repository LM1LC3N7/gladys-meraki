// -----------------------------------------------------------------------------
// The integration against the SDK's fake Gladys and the simulated Dashboard
// (test/helpers/fakeMeraki.js), with the exact wiring of the container
// (src/handlers.js). The app's timers are virtual (the kit's testClock: they
// fire only on `advance`), the network is real (127.0.0.1): every wait on the
// network is bounded in real time, so a test fails, it never hangs.
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { MerakiApp } from '../../src/app.js';
import { KINDS } from '../../src/devices.js';
import { registerHandlers } from '../../src/handlers.js';
import { memoryStore } from '../../src/store.js';
import { testClock } from '../kit/clock.mjs';
import { KEY, MAC1, MAC3, ORG, fakeMeraki } from './fakeMeraki.js';

/** Real-time wait for a condition, bounded: throws (never hangs) after `timeout` ms. */
export async function waitFor(fn, what = 'the condition', timeout = 4000) {
  const end = performance.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A promise bounded in real time: rejects (never hangs) after `timeout` ms. */
export function within(promise, what = 'the promise', timeout = 6000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} never settled`)), timeout);
    }),
  ]).finally(() => clearTimeout(timer));
}

export const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Bounded in real time: runs the due virtual timers (advancing `step` ms each
 * turn: the 250 ms spacing of the requests) until `fn()` is true; throws
 * (never hangs) after `timeout` real ms.
 */
export async function until(ctx, fn, what = 'the condition', { step = 300, timeout = 5000 } = {}) {
  const end = performance.now() + timeout;
  for (;;) {
    await ctx.clock.advance(step);
    const value = await fn();
    if (value) return value;
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** The loop is idle: no read in flight, the next one scheduled. */
export const idle = (ctx, what = 'the loop idle') =>
  until(ctx, () => !ctx.app.reading && ctx.app.readTimer !== undefined, what);

const PREFIX = 'ext:test-integration';

/** A created device (as a user would create it from the Discovery). */
export function created(kind, id) {
  const ext = `${PREFIX}:${KINDS[kind].type}:${id}`;
  return {
    external_id: ext,
    name: `${kind} ${id}`,
    features: KINDS[kind].features.map(([key]) => ({ external_id: `${ext}:${key}`, name: key })),
  };
}

/** The devices of the default simulated organization, all created. */
export const allCreated = () => [
  created('org', ORG),
  created('network', 'N_100'),
  created('network', 'N_200'),
  created('device', 'q2xx-aaaa-0001'),
  created('device', 'q2xx-aaaa-0002'),
  created('device', 'q2sw-bbbb-0001'),
  created('client', MAC1),
  created('client', MAC3),
];

export async function setup(
  t,
  {
    server = {},
    config = {},
    memory = null,
    store,
    connect = true,
    devices = allCreated(),
    getConfig,
    clock = testClock(),
    timeouts = { request: 3000, idle: 1000 },
  } = {},
) {
  // A server given (`server.close`): the same Dashboard for a second app (a restart).
  const mk = typeof server.close === 'function' ? server : await fakeMeraki(server);
  if (mk !== server) t.after(() => mk.close());
  const kept = store ?? memoryStore(memory);
  const raw = {
    api_key: KEY,
    tracked_macs: 'aa:bb:cc:00:00:01, AA-BB-CC-00-00-03',
    language: 'en',
    ...config,
  };
  const gladys = createFakeGladys({ config: raw, devices });
  if (getConfig) gladys.getConfig = getConfig;
  const logs = [];
  const logger = Object.fromEntries(
    ['debug', 'info', 'warn', 'error'].map((l) => [
      l,
      (...a) => logs.push(`${l}: ${a.map((x) => (x instanceof Error ? x.message : x)).join(' ')}`),
    ]),
  );
  const app = new MerakiApp({
    gladys,
    logger,
    store: kept,
    now: clock.now,
    mono: clock.monotonic,
    timers: clock.timers,
    base: mk.base,
    timeouts,
  });
  registerHandlers(gladys, app, logger);
  t.after(() => app.shutdown());
  const ctx = { mk, gladys, app, clock, store: kept, logs, raw };
  if (connect) await within(gladys.connect(), 'connect');
  return ctx;
}

/** Starts the app and waits for the first full read. */
export async function online(t, options = {}) {
  const ctx = await setup(t, options);
  await until(ctx, () => ctx.app.online && !ctx.app.reading, 'online');
  await idle(ctx);
  return ctx;
}

/** The last state published for a feature. */
export const stateOf = (ctx, kind, id, key) =>
  ctx.gladys.fake.lastState(`${PREFIX}:${KINDS[kind].type}:${id}:${key}`);

/** The text of the last connection status, in English. */
export const statusText = (ctx) => {
  const s = ctx.gladys.fake.connectionStatus;
  const m = s?.message;
  return typeof m === 'string' ? m : (m?.en ?? '');
};

/** Moves the virtual clock to the next read and waits for it to finish. */
export async function nextRead(ctx, ms = ctx.app.readInterval()) {
  const before = ctx.mk.asked('orgs');
  await ctx.clock.advance(ms);
  await until(ctx, () => ctx.mk.asked('orgs') > before, 'the next read');
  await idle(ctx);
}
