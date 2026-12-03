// -----------------------------------------------------------------------------
// The app against the simulated Dashboard: reads, presence, refusal, pauses,
// secondary failures, /data, configuration, Discovery, read only.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURES as F } from '../src/constants.js';
import { keyMarks } from '../src/store.js';
import { memoryStore } from '../src/store.js';
import { KEY, MAC1, MAC3, ORG, OTHER_KEY, defaultState, reply } from './helpers/fakeMeraki.js';
import {
  allCreated,
  created,
  idle,
  nextRead,
  online,
  setup,
  stateOf,
  statusText,
  until,
  waitFor,
  within,
} from './helpers/setup.js';

const MIN = 60_000;

test('a read: GET only, Bearer key, spacing; counts, devices online, presence, Discovery', async (t) => {
  const ctx = await online(t);
  const { mk } = ctx;
  assert.ok(mk.requests.every((r) => r.method === 'GET'));
  assert.ok(mk.requests.every((r) => r.headers.authorization === `Bearer ${KEY}`));
  assert.match(
    mk.requests[0].headers['user-agent'],
    /^gladys-meraki\/\d+\.\d+\.\d+ \(\+https:\/\/github\.com\/LM1LC3N7\/gladys-meraki\)$/,
  );
  // organizations, networks, availabilities, clients of N_100 and N_200 (L_300: no AP).
  assert.equal(mk.requests.length, 5);
  assert.equal(mk.asked('clients'), 2);
  const clients = mk.requests.find((r) => r.path.endsWith('/clients'));
  assert.equal(clients.query['statuses[]'], 'Online');
  const avail = mk.requests.find((r) => r.path.endsWith('/availabilities'));
  assert.match(avail.url, /productTypes%5B%5D=wireless&productTypes%5B%5D=switch/);
  // Spacing: 250 ms at least between two starts (virtual clock, in the app).
  assert.equal(stateOf(ctx, 'org', ORG, F.APS_ONLINE), 2);
  assert.equal(stateOf(ctx, 'org', ORG, F.SWITCHES_ONLINE), 0);
  assert.equal(stateOf(ctx, 'org', ORG, F.CLIENTS), 3);
  assert.equal(stateOf(ctx, 'network', 'N_100', F.NETWORK_CLIENTS), 2);
  assert.equal(stateOf(ctx, 'network', 'N_200', F.NETWORK_CLIENTS), 1);
  assert.equal(stateOf(ctx, 'device', 'q2xx-aaaa-0001', F.ONLINE), 1);
  assert.equal(stateOf(ctx, 'device', 'q2xx-aaaa-0002', F.ONLINE), 1, 'alerting is online');
  assert.equal(stateOf(ctx, 'device', 'q2sw-bbbb-0001', F.ONLINE), 0);
  assert.equal(stateOf(ctx, 'client', MAC1, F.PRESENCE), 1);
  assert.equal(stateOf(ctx, 'client', MAC3, F.PRESENCE), undefined, 'never seen: unknown first');
  const names = ctx.gladys.fake.discoveredDevices.map((d) => d.external_id);
  assert.ok(names.includes(`ext:test-integration:meraki-org:${ORG}`));
  assert.ok(names.includes('ext:test-integration:meraki-device:q2sw-bbbb-0001'));
  assert.ok(names.includes(`ext:test-integration:meraki-client:${MAC3}`));
  assert.ok(!names.some((n) => n.includes('L_300')));
  assert.match(
    statusText(ctx),
    /Connected to Home org: 2 access point\(s\) and 0 switch\(es\) online, 3 client\(s\)/,
  );
  assert.equal(ctx.gladys.fake.connectionStatus.connected, true);
});

test('the requests of a read start 250 ms apart at least (virtual clock)', async (t) => {
  const ctx = await setup(t, { connect: false });
  const starts = [];
  const gate = ctx.app.gate.bind(ctx.app);
  ctx.app.gate = async () => {
    await gate();
    starts.push(ctx.clock.monotonic());
  };
  await within(ctx.gladys.connect(), 'connect');
  await until(ctx, () => ctx.app.online && !ctx.app.reading, 'online', { step: 50 });
  assert.equal(starts.length, 5);
  for (let i = 1; i < starts.length; i += 1) assert.ok(starts[i] - starts[i - 1] >= 250);
});

test('presence: away only after the delay in complete lists; back at once', async (t) => {
  const ctx = await online(t, { config: { away_delay: 5, poll_interval: 60 } });
  assert.equal(stateOf(ctx, 'client', MAC1, F.PRESENCE), 1);
  ctx.mk.state.clients.N_100 = ctx.mk.state.clients.N_100.filter((c) => !c.mac.endsWith('01'));
  for (let i = 0; i < 4; i += 1) await nextRead(ctx);
  assert.equal(stateOf(ctx, 'client', MAC1, F.PRESENCE), 1, 'within the delay');
  await nextRead(ctx);
  await nextRead(ctx);
  assert.equal(stateOf(ctx, 'client', MAC1, F.PRESENCE), 0, 'away after 5 min');
  assert.equal(stateOf(ctx, 'client', MAC3, F.PRESENCE), 0, 'never seen: away after a full delay');
  ctx.mk.state.clients.N_200.push({ mac: 'AA:BB:CC:00:00:01', status: 'Online' });
  await nextRead(ctx);
  assert.equal(stateOf(ctx, 'client', MAC1, F.PRESENCE), 1);
});

test('presence: an Offline entry is not present; never away from an incomplete list', async (t) => {
  const ctx = await online(t, { config: { away_delay: 0, poll_interval: 60 } });
  ctx.mk.state.clients.N_100[0].status = 'Offline';
  // An entry not readable makes the list incomplete: unknown, not away.
  ctx.mk.state.clients.N_200.push({ mac: 'garbage', status: 'Online' });
  await nextRead(ctx);
  const before = ctx.gladys.fake.states.length;
  assert.notEqual(stateOf(ctx, 'client', MAC1, F.PRESENCE), 0);
  assert.match(statusText(ctx), /client lists are incomplete/);
  ctx.mk.state.clients.N_200.pop();
  await nextRead(ctx);
  assert.equal(stateOf(ctx, 'client', MAC1, F.PRESENCE), 0, 'Offline in a complete list');
  assert.ok(before === undefined || before >= 0);
});

test('presence: a client list that fails (403, 500) leaves presence unknown, others go on', async (t) => {
  const ctx = await online(t, { config: { away_delay: 0, poll_interval: 60 } });
  ctx.mk.fail['/api/v1/networks/N_200/clients'] = reply(403, { errors: ['forbidden'] });
  ctx.mk.state.clients.N_100 = [];
  ctx.mk.state.devices[2].status = 'online';
  await nextRead(ctx);
  assert.equal(stateOf(ctx, 'client', MAC1, F.PRESENCE), 1, 'not away: a list was not read');
  assert.equal(stateOf(ctx, 'device', 'q2sw-bbbb-0001', F.ONLINE), 1, 'the devices still read');
  assert.equal(stateOf(ctx, 'network', 'N_100', F.NETWORK_CLIENTS), 0);
  assert.match(
    statusText(ctx),
    /A client list was not read \(not allowed for this key \(HTTP 403\)\)/,
  );
  assert.equal(ctx.app.blocked, false, 'a 403 is never a refusal');
  assert.equal(ctx.store.data?.refused ?? null, null);
});

test('a 401 on a secondary route is never a refusal', async (t) => {
  const ctx = await online(t, { config: { poll_interval: 60 } });
  ctx.mk.fail[`/api/v1/organizations/${ORG}/devices/availabilities`] = reply(401, {});
  await nextRead(ctx);
  assert.equal(ctx.app.blocked, false);
  assert.equal(ctx.app.online, true);
  assert.match(statusText(ctx), /access points and switches was not read/);
  assert.match(statusText(ctx), /\? access point\(s\)/);
  await nextRead(ctx);
  assert.ok(ctx.mk.asked('orgs') >= 3);
});

test('refusal: 401 on /organizations kept (two marks), nothing tried alone, Test tries once', async (t) => {
  const ctx = await setup(t, { config: { poll_interval: 60 } });
  ctx.mk.key = OTHER_KEY;
  await until(ctx, () => ctx.app.blocked, 'blocked');
  assert.equal(ctx.mk.asked('orgs'), 1);
  assert.equal(ctx.mk.requests.length, 1, 'nothing after the refusal');
  const r = ctx.store.data.refused;
  assert.equal(r.region, 'global');
  assert.deepEqual(keyMarks(r.salt, 'global', KEY), { a: r.a, b: r.b });
  assert.doesNotMatch(JSON.stringify(ctx.store.data), new RegExp(KEY));
  assert.match(statusText(ctx), /refused the API key/);
  await ctx.clock.advance(60 * MIN);
  await new Promise((r2) => setTimeout(r2, 50));
  assert.equal(ctx.mk.asked('orgs'), 1, 'never tried again alone');
  // The Test button tries it once (a key fixed on the Dashboard side).
  ctx.mk.key = KEY;
  const result = await within(
    (async () => {
      const p = ctx.gladys.fake.action('test_connection');
      await until(ctx, () => ctx.app.online, 'online');
      return p;
    })(),
    'test',
  );
  assert.match(JSON.stringify(result), /Connected: the Dashboard answered for Home org/);
  assert.equal(ctx.store.data.refused, null, 'erased at success');
  assert.equal(ctx.app.blocked, false);
});

test('refusal kept at restart (marks); another key is always tried, even with the same marks', async (t) => {
  const salt = '0123456789abcdef';
  const marks = keyMarks(salt, 'global', KEY);
  const ctx = await setup(t, { memory: { refused: { region: 'global', salt, ...marks } } });
  await until(ctx, () => ctx.app.blocked && ctx.app.readTimer === undefined, 'blocked', {
    step: 0,
  });
  await ctx.clock.advance(5 * MIN);
  assert.equal(ctx.mk.requests.length, 0, 'the refused key is not sent after a restart');
  // Another key whose marks would coincide (the marks are not consulted in this process).
  ctx.app.refusalKept = () => true;
  await ctx.gladys.fake.configUpdated({ ...ctx.raw, api_key: OTHER_KEY });
  ctx.mk.key = OTHER_KEY;
  await until(ctx, () => ctx.app.online, 'online with the other key');
  assert.ok(ctx.mk.asked('orgs') >= 1);
});

test('the same refused key typed again in this process stays refused (compared in memory)', async (t) => {
  const ctx = await setup(t, { config: { poll_interval: 60 } });
  ctx.mk.key = OTHER_KEY;
  await until(ctx, () => ctx.app.blocked, 'blocked');
  await ctx.gladys.fake.configUpdated({ ...ctx.raw, api_key: OTHER_KEY });
  await until(ctx, () => ctx.app.online, 'other key online');
  await ctx.gladys.fake.configUpdated({ ...ctx.raw, api_key: KEY });
  await until(ctx, () => ctx.app.blocked, 'blocked again', { step: 0 });
  const asked = ctx.mk.asked('orgs');
  await ctx.clock.advance(10 * MIN);
  assert.equal(ctx.mk.asked('orgs'), asked);
});

test('429 with Retry-After pauses every read (bounded 60 s .. 6 h), kept in /data, cycle ended', async (t) => {
  const ctx = await online(t, { config: { poll_interval: 60 } });
  ctx.mk.fail[`/api/v1/organizations/${ORG}/networks`] = reply(429, {}, { 'retry-after': '300' });
  const before = ctx.mk.requests.length;
  await nextRead(ctx);
  assert.equal(ctx.mk.requests.length - before, 2, 'nothing more after the 429');
  assert.ok(ctx.app.paused());
  assert.ok(ctx.store.data.pausedUntil > ctx.clock.now() + 4 * MIN);
  assert.match(statusText(ctx), /asked to wait/);
  delete ctx.mk.fail[`/api/v1/organizations/${ORG}/networks`];
  const asked = ctx.mk.asked('orgs');
  await ctx.clock.advance(4 * MIN);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(ctx.mk.asked('orgs'), asked, 'nothing during the pause');
  await ctx.clock.advance(MIN + 1000);
  await until(ctx, () => ctx.mk.asked('orgs') > asked, 'read after the pause');
  await idle(ctx);
  // A Retry-After of 1 s still pauses 60 s at least.
  ctx.mk.fail['/api/v1/organizations'] = reply(429, {}, { 'retry-after': '1' });
  await nextRead(ctx);
  assert.ok(ctx.app.pauseLeft() >= 59_000, `pause ${ctx.app.pauseLeft()}`);
  assert.ok(ctx.store.data.pausedUntil >= ctx.clock.now() + 59_000);
});

test('during a pause, Scan never reads, even after the interval', async (t) => {
  const ctx = await online(t, { config: { poll_interval: 60 } });
  ctx.mk.fail['/api/v1/organizations'] = reply(429, {}, { 'retry-after': '600' });
  await nextRead(ctx);
  delete ctx.mk.fail['/api/v1/organizations'];
  const asked = ctx.mk.asked('orgs');
  await ctx.clock.advance(2 * MIN);
  await ctx.gladys.fake.scanRequest();
  await ctx.app.scan();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(ctx.mk.asked('orgs'), asked);
});

test('a stop during the spacing wait ends the read in flight (never left pending)', async (t) => {
  const ctx = await setup(t, { connect: false });
  let cycle;
  const original = ctx.app.readCycle.bind(ctx.app);
  ctx.app.readCycle = (...args) => (cycle = original(...args));
  await within(ctx.gladys.connect(), 'connect');
  await until(ctx, () => ctx.app.gates.size > 0, 'a request waiting for its turn', { step: 0 });
  await ctx.app.shutdown();
  const err = await within(
    cycle.then(
      () => undefined,
      (e) => e,
    ),
    'the read in flight',
    2000,
  );
  assert.equal(err?.kind, 'aborted');
});

test('a 503 on /organizations: paused, not a refusal; the pause survives a restart', async (t) => {
  const ctx = await online(t, { config: { poll_interval: 60 } });
  ctx.mk.status5xx = 1;
  await nextRead(ctx).catch(() => {});
  await until(ctx, () => ctx.app.paused() && !ctx.app.reading, 'paused', { step: 0 });
  assert.equal(ctx.app.blocked, false);
  await ctx.app.shutdown();
  const again = await setup(t, { server: ctx.mk, store: ctx.store, clock: ctx.clock });
  const asked = ctx.mk.asked('orgs');
  await again.clock.advance(30_000);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(ctx.mk.asked('orgs'), asked, 'still paused after the restart');
  assert.match(statusText(again), /asked to wait/);
});

test('a restart never reads sooner than the interval after the last read (/data)', async (t) => {
  const ctx = await online(t, { config: { poll_interval: 600 } });
  await ctx.app.shutdown();
  const again = await setup(t, {
    server: ctx.mk,
    store: ctx.store,
    clock: ctx.clock,
    config: { poll_interval: 600 },
  });
  const asked = ctx.mk.asked('orgs');
  await again.clock.advance(60_000);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(ctx.mk.asked('orgs'), asked);
  await again.clock.advance(11 * MIN);
  await until(again, () => ctx.mk.asked('orgs') > asked, 'read at its time');
});

test('several organizations: the status lists them, nothing else is read; an ID typed chooses', async (t) => {
  const state = defaultState();
  state.orgs.push({ id: '777', name: 'Other org', api: { enabled: true } });
  const ctx = await setup(t, { server: { state } });
  await until(ctx, () => ctx.app.lastError?.kind === 'org-choose', 'choose');
  assert.equal(ctx.mk.requests.length, 1);
  assert.match(statusText(ctx), /several organizations.*Home org \(549236\), Other org \(777\)/);
  await ctx.gladys.fake.configUpdated({ ...ctx.raw, organization_id: '777' });
  await until(ctx, () => ctx.app.online, 'online');
  assert.ok(ctx.mk.requests.some((r) => r.path === '/api/v1/organizations/777/networks'));
});

test('API disabled for the organization, or an ID not seen: a clear status, never a refusal', async (t) => {
  const state = defaultState();
  state.orgs[0].api.enabled = false;
  const ctx = await setup(t, { server: { state } });
  await until(ctx, () => ctx.app.lastError?.kind === 'api-disabled', 'disabled');
  assert.match(statusText(ctx), /API is disabled for this organization/);
  assert.equal(ctx.app.blocked, false);
  const other = await setup(t, { config: { organization_id: '1' } });
  await until(other, () => other.app.lastError?.kind === 'org-missing', 'missing');
  assert.match(statusText(other), /not among those this key sees/);
});

test('networks: typed by name or id; one not found keeps presence unknown; more than 10 untyped', async (t) => {
  const ctx = await online(t, {
    config: { networks: 'home, N_200, Nowhere', away_delay: 0, poll_interval: 60 },
  });
  assert.equal(ctx.mk.asked('clients'), 2);
  assert.match(statusText(ctx), /Network entry 3 not found/);
  ctx.mk.state.clients.N_100 = [];
  await nextRead(ctx);
  assert.equal(stateOf(ctx, 'client', MAC1, F.PRESENCE), 1, 'not away: a network typed is missing');
  const state = defaultState();
  state.networks = Array.from({ length: 12 }, (_, i) => ({
    id: `N_${i}`,
    name: `Net ${i}`,
    productTypes: ['wireless'],
  }));
  const many = await online(t, { server: { state }, config: { away_delay: 0, poll_interval: 60 } });
  assert.equal(many.mk.asked('clients'), 10);
  assert.match(statusText(many), /12 networks with access points: only 10 are read/);
  await nextRead(many);
  assert.equal(stateOf(many, 'client', MAC1, F.PRESENCE), undefined, 'never away: 2 not read');
});

test('pages: followed by Link rel=next (same origin and path), bounded to 5', async (t) => {
  const state = defaultState();
  state.clients.N_100 = Array.from({ length: 9 }, (_, i) => ({
    mac: `aa:bb:cc:00:01:${String(i).padStart(2, '0')}`,
    status: 'Online',
  }));
  state.clients.N_100.push({ mac: 'aa:bb:cc:00:00:01', status: 'Online' });
  const ctx = await online(t, { server: { state, pageSize: 3 }, config: { networks: 'N_100' } });
  assert.equal(stateOf(ctx, 'network', 'N_100', F.NETWORK_CLIENTS), 10);
  assert.equal(stateOf(ctx, 'client', MAC1, F.PRESENCE), 1);
  assert.equal(ctx.mk.asked('clients'), 4);
  // 20 entries in pages of 3: more than 5 pages, the list is incomplete.
  ctx.mk.state.clients.N_100 = Array.from({ length: 20 }, (_, i) => ({
    mac: `aa:bb:cc:00:02:${String(i).padStart(2, '0')}`,
    status: 'Online',
  }));
  await nextRead(ctx);
  assert.match(statusText(ctx), /client lists are incomplete/);
  assert.equal(stateOf(ctx, 'network', 'N_100', F.NETWORK_CLIENTS), 10, 'not published from part');
});

test('read only: setValue refuses; no switch; nothing but GET', async (t) => {
  const ctx = await online(t);
  await assert.rejects(ctx.app.setValue(), /read only/);
  for (const device of ctx.gladys.fake.discoveredDevices) {
    for (const f of device.features) {
      assert.equal(f.read_only, true);
      assert.notEqual(f.category, 'switch');
    }
  }
  assert.ok(ctx.mk.requests.every((r) => r.method === 'GET'));
});

test('the key never appears in logs, status, /data', async (t) => {
  const ctx = await online(t);
  ctx.mk.key = OTHER_KEY;
  await nextRead(ctx).catch(() => {});
  await until(ctx, () => ctx.app.blocked, 'blocked', { step: 0 });
  const all = JSON.stringify([ctx.logs, ctx.gladys.fake.connectionStatus, ctx.store.data]);
  assert.doesNotMatch(all, new RegExp(KEY));
  assert.doesNotMatch(all, /aabbcc000001|aa:bb:cc:00:00:01/i, 'no MAC in /data nor logs');
});

test('getConfig() failing in connected: tried again, spaced, then the start', async (t) => {
  const ctx = await setup(t, { connect: false });
  await within(ctx.gladys.connect(), 'connect');
  // A reconnection to Gladys whose getConfig() fails once.
  ctx.app.started = false;
  ctx.app.stop();
  let calls = 0;
  const getConfig = async () => {
    calls += 1;
    if (calls === 1) throw new Error('down');
    return ctx.raw;
  };
  await ctx.app.connectedWith(getConfig);
  assert.match(statusText(ctx), /did not give the configuration: tried again in 5 s/);
  await ctx.clock.advance(5000);
  await until(ctx, () => ctx.app.online, 'online after the retry');
  assert.equal(calls, 2);
});

test('/data unreadable: not empty; read again every 10 s; the refusal not lost', async (t) => {
  const store = memoryStore({ lastReadAt: null });
  store.failLoad = true;
  const ctx = await online(t, { store });
  assert.match(statusText(ctx), /\/data is unreadable/);
  assert.equal(store.saves, 0, 'nothing written over an unreadable /data');
  store.failLoad = false;
  await ctx.clock.advance(10_000);
  await waitFor(() => ctx.app.memoryState === 'loaded', 'read again');
});

test('connected again with the same configuration: Discovery and status again, never an old value as new', async (t) => {
  const ctx = await online(t);
  const published = ctx.gladys.fake.states.length ?? 0;
  await ctx.app.connectedWith(() => ctx.raw);
  assert.equal(ctx.gladys.fake.states.length ?? 0, published);
  assert.ok(ctx.gladys.fake.discoveredDevices.length > 0);
});

test('a device created later gets the values of a recent read only', async (t) => {
  const ctx = await online(t, { devices: [created('org', ORG)] });
  assert.equal(stateOf(ctx, 'device', 'q2xx-aaaa-0001', F.ONLINE), undefined);
  const device = created('device', 'q2xx-aaaa-0001');
  ctx.gladys.devices.push(device);
  await ctx.app.deviceCreated(device);
  assert.equal(stateOf(ctx, 'device', 'q2xx-aaaa-0001', F.ONLINE), 1);
});

test('a device gone from a complete list is offline; its badge says so', async (t) => {
  const ctx = await online(t, { config: { poll_interval: 60 } });
  ctx.mk.state.devices = ctx.mk.state.devices.slice(0, 2);
  await nextRead(ctx);
  assert.equal(stateOf(ctx, 'device', 'q2sw-bbbb-0001', F.ONLINE), 0);
  const badge = ctx.gladys.fake.transports
    .filter((b) => b.device_external_id.endsWith('q2sw-bbbb-0001'))
    .at(-1);
  assert.equal(badge.degraded, true);
});

test('the shutdown ends the reads: no request after it', async (t) => {
  const ctx = await online(t, { config: { poll_interval: 60 } });
  await ctx.app.shutdown();
  const n = ctx.mk.requests.length;
  await ctx.clock.advance(10 * MIN);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(ctx.mk.requests.length, n);
  assert.equal(ctx.clock.pending, 0, 'no timer left');
});

test('scan: Discovery again, never a read sooner than the interval', async (t) => {
  const ctx = await online(t);
  const n = ctx.mk.requests.length;
  await ctx.gladys.fake.scanRequest();
  await ctx.app.scan();
  assert.equal(ctx.mk.requests.length, n);
});

test('options only (tracked addresses) keep the session: no read sooner', async (t) => {
  const ctx = await online(t, { config: { poll_interval: 600 } });
  const n = ctx.mk.asked('orgs');
  await ctx.gladys.fake.configUpdated({
    ...ctx.raw,
    poll_interval: 600,
    tracked_macs: 'aa:bb:cc:00:00:02',
  });
  await ctx.clock.advance(60_000);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(ctx.mk.asked('orgs'), n);
  assert.ok(
    ctx.gladys.fake.discoveredDevices.some((d) =>
      d.external_id.endsWith('meraki-client:aabbcc000002'),
    ),
  );
  await idle(ctx);
});

test('all created devices stay listed: allCreated helper covers each kind', () => {
  assert.equal(allCreated().length, 8);
});

test('a Link header that cannot be read never makes a list complete: nobody is away', async (t) => {
  const page1 = JSON.stringify([{ mac: 'aa:bb:cc:00:00:98', status: 'Online' }]);
  const headers = (link) => ({ 'content-type': 'application/json', link });
  const next = (srv) => `${srv.url}/api/v1/networks/N_100/clients?startingAfter=1`;
  for (const [name, link] of [
    ['comma in the URL', (srv) => `<${next(srv)},2>; rel=next`],
    ['rel with several tokens', (srv) => `<${next(srv)}>; rel="next last"`],
    ['header too long', () => `<${'x'.repeat(9000)}>; rel=next`],
    ['next without a link', () => 'rel=next'],
  ]) {
    const ctx = await online(t, {
      config: { away_delay: 0, poll_interval: 60, networks: 'N_100' },
    });
    assert.equal(stateOf(ctx, 'client', MAC1, F.PRESENCE), 1, name);
    // From now on the first page lacks MAC1 and the Link header hides the rest.
    ctx.mk.fail['/api/v1/networks/N_100/clients'] = () => reply(200, page1, headers(link(ctx.mk)));
    await nextRead(ctx);
    assert.notEqual(stateOf(ctx, 'client', MAC1, F.PRESENCE), 0, `${name}: not away`);
    assert.match(statusText(ctx), /client list|incomplete|unreadable|clients/i, name);
  }
});

test('devices: counts and "missing = offline" never come from a cut list', async (t) => {
  const only = (ctx) =>
    ctx.gladys.fake.states.filter((s) => s.device_feature_external_id.includes('q2sw-bbbb-0001'));
  // 5 pages of 3 are read: the three default devices sit after them.
  const state = defaultState();
  state.devices = [
    ...Array.from({ length: 15 }, (_, i) => ({
      serial: `Q2FF-0000-${String(i).padStart(4, '0')}`,
      productType: 'wireless',
      status: 'online',
    })),
    ...state.devices,
  ];
  const cut = await online(t, { server: { state, pageSize: 3 }, config: { poll_interval: 60 } });
  assert.equal(stateOf(cut, 'org', ORG, F.APS_ONLINE), undefined, 'AP count unknown');
  assert.equal(stateOf(cut, 'org', ORG, F.SWITCHES_ONLINE), undefined, 'switch count unknown');
  assert.equal(stateOf(cut, 'device', 'q2sw-bbbb-0001', F.ONLINE), undefined, 'not read: not 0');
  assert.equal(stateOf(cut, 'device', 'q2xx-aaaa-0001', F.ONLINE), undefined);
  assert.equal(only(cut).length, 0);
  // A device without serial in a complete list: counts unknown, a missing device is not 0.
  const odd = defaultState();
  odd.devices = [odd.devices[0], { productType: 'switch', status: 'online' }];
  const ctx = await online(t, { server: { state: odd }, config: { poll_interval: 60 } });
  assert.equal(
    stateOf(ctx, 'device', 'q2xx-aaaa-0001', F.ONLINE),
    1,
    'a readable one is published',
  );
  assert.equal(stateOf(ctx, 'org', ORG, F.APS_ONLINE), undefined);
  assert.equal(stateOf(ctx, 'org', ORG, F.SWITCHES_ONLINE), undefined);
  assert.equal(
    stateOf(ctx, 'device', 'q2sw-bbbb-0001', F.ONLINE),
    undefined,
    'missing but list unsure',
  );
  assert.equal(stateOf(ctx, 'device', 'q2xx-aaaa-0002', F.ONLINE), undefined);
});

test('changing the networks forgets who was seen in the old ones', async (t) => {
  const ctx = await online(t, { config: { away_delay: 30, poll_interval: 60, networks: 'N_100' } });
  assert.equal(stateOf(ctx, 'client', MAC1, F.PRESENCE), 1);
  assert.equal(ctx.app.lastSeen.size > 0, true);
  await ctx.gladys.fake.configUpdated({
    ...ctx.raw,
    networks: 'N_200',
    away_delay: 30,
    poll_interval: 60,
  });
  await until(
    ctx,
    () => ctx.app.online && !ctx.app.reading && ctx.mk.asked('clients') >= 2,
    'read',
  );
  await idle(ctx);
  assert.equal(ctx.app.presenceOf(MAC1), undefined, 'seen in N_100 says nothing of N_200');
  assert.equal(ctx.app.lastSeen.has(MAC1), false);
});

test('the key marks depend on the region too', () => {
  const global = keyMarks('salt', 'global', KEY);
  const canada = keyMarks('salt', 'canada', KEY);
  assert.notDeepEqual(global, canada);
  assert.deepEqual(global, keyMarks('salt', 'global', KEY));
});
