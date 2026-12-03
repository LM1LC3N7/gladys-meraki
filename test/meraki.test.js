// -----------------------------------------------------------------------------
// The client of the Dashboard API against local HTTP servers: routes allowed,
// key only where it belongs, redirects, pages, sizes, delays, errors; and the
// readers of the answers.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { MerakiError, allowedPath, createMeraki, nextLinkOf, retryAfterOf } from '../src/meraki.js';
import { clientsOf, devicesOf, networksOf, onlineOf, organizationsOf } from '../src/model.js';
import { httpServer, reply } from './kit/http.mjs';
import { closed, listen } from './kit/util.mjs';
import { KEY } from './helpers/fakeMeraki.js';

const json = (body, headers = {}) =>
  reply(200, JSON.stringify(body), { 'content-type': 'application/json', ...headers });

async function server(t, routes) {
  const srv = await httpServer({ routes });
  t.after(() => srv.close());
  return srv;
}

const client = (srv, extra = {}) =>
  createMeraki({
    base: `${srv.url}/api/v1`,
    key: KEY,
    timeouts: { request: 2000, idle: 300 },
    ...extra,
  });

test('only the four GET routes are allowed', async () => {
  assert.ok(allowedPath('/organizations'));
  assert.ok(allowedPath('/organizations/123/networks'));
  assert.ok(allowedPath('/organizations/123/devices/availabilities'));
  assert.ok(allowedPath('/networks/N_1/clients'));
  for (const bad of [
    '/organizations/123/devices',
    '/devices/Q2XX/reboot',
    '/networks/N_1/clients/abc',
    '/organizations/../x/networks',
    '/networks/N_1:2/clients',
    '/organizations/',
  ]) {
    assert.ok(!allowedPath(bad), bad);
  }
  const api = createMeraki({
    base: 'http://127.0.0.1:9/api/v1',
    key: KEY,
    fetch: () => assert.fail('sent'),
  });
  await assert.rejects(api.list('/devices/Q2XX/reboot'), { kind: 'route' });
});

test('a list: GET with the Bearer key, Accept JSON, arrays in the query', async (t) => {
  const srv = await server(t, { 'GET /api/v1/organizations': json([{ id: '1' }]) });
  const out = await client(srv).list('/organizations', { perPage: 3, statuses: ['Online'] });
  assert.deepEqual(out, { items: [{ id: '1' }], complete: true });
  const r = srv.requests[0];
  assert.equal(r.method, 'GET');
  assert.equal(r.headers.authorization, `Bearer ${KEY}`);
  assert.equal(r.headers.accept, 'application/json');
  assert.equal(r.query['statuses[]'], 'Online');
});

test('errors by status: 401, 403, 404, 429 (Retry-After), 5xx, other; never the key nor the URL', async (t) => {
  const cases = [
    [401, 'unauth'],
    [403, 'forbidden'],
    [404, 'notfound'],
    [429, 'rate'],
    [502, 'server'],
    [418, 'http'],
  ];
  for (const [status, kind] of cases) {
    const srv = await server(t, {
      'GET /api/v1/organizations': reply(status, '{}', { 'retry-after': '7' }),
    });
    const err = await client(srv)
      .list('/organizations')
      .then(
        () => assert.fail('no error'),
        (e) => e,
      );
    assert.equal(err.kind, kind, String(status));
    assert.doesNotMatch(String(err.message), new RegExp(`${KEY}|127\\.0\\.0\\.1|organizations`));
    if (status === 429) assert.equal(err.retryAfter, 7000);
  }
});

test('Retry-After: seconds, or an HTTP date against the Date of the answer', () => {
  assert.equal(retryAfterOf('120'), 120_000);
  assert.equal(
    retryAfterOf('Wed, 02 Dec 2026 10:01:00 GMT', 'Wed, 02 Dec 2026 10:00:00 GMT'),
    60_000,
  );
  assert.equal(retryAfterOf('Wed, 02 Dec 2026 10:01:00 GMT', undefined), undefined);
  assert.equal(retryAfterOf('soon'), undefined);
  assert.equal(retryAfterOf(null), undefined);
});

test('pages: rel=next followed on the same origin and path only, 5 pages at most', async (t) => {
  let srv;
  const page = (r) => {
    const n = Number(r.query.startingAfter ?? 0);
    const next = `${srv.url}/api/v1/networks/N_1/clients?perPage=1&startingAfter=${n + 1}`;
    return json([{ n }], { link: `<${next}>; rel="next"` });
  };
  srv = await server(t, { 'GET /api/v1/networks/N_1/clients': page });
  const out = await client(srv).list('/networks/N_1/clients');
  assert.equal(out.items.length, 5);
  assert.equal(out.complete, false);
  assert.equal(srv.requests.length, 5);
  // A next link to another path, or another host: refused, nothing sent there.
  const other = await httpServer({ routes: {} });
  t.after(() => other.close());
  for (const link of [
    '</api/v1/organizations>; rel=next',
    `<${other.url}/api/v1/networks/N_1/clients>; rel=next`,
  ]) {
    const s = await server(t, { 'GET /api/v1/networks/N_1/clients': json([], { link }) });
    await assert.rejects(client(s).list('/networks/N_1/clients'), { kind: 'format' });
  }
  assert.equal(other.requests.length, 0);
  // maxItems: more entries than kept: incomplete.
  const s = await server(t, { 'GET /api/v1/organizations': json([1, 2, 3]) });
  assert.deepEqual(await client(s).list('/organizations', {}, { maxItems: 2 }), {
    items: [1, 2],
    complete: false,
  });
});

test('the Link header read: rel=next among others, quoted or not, tokens, commas in URLs', () => {
  assert.equal(
    nextLinkOf('<https://a/x?p=1>; rel=first, <https://a/x?p=2>; rel=next'),
    'https://a/x?p=2',
  );
  assert.equal(nextLinkOf('<https://a/x?p=2>; rel="next"'), 'https://a/x?p=2');
  assert.equal(nextLinkOf('<https://a/x?p=2>; REL="Next"'), 'https://a/x?p=2');
  assert.equal(nextLinkOf('<https://a/x?p=2>; rel="next last"'), 'https://a/x?p=2');
  assert.equal(nextLinkOf('<https://a/x?p=2>; title="a, b"; rel=next'), 'https://a/x?p=2');
  assert.equal(nextLinkOf('<https://a/x?ids=1,2&p=2>; rel=next'), 'https://a/x?ids=1,2&p=2');
  assert.equal(
    nextLinkOf('<https://a/x?ids=1,2&p=1>; rel=first, <https://a/x?p=2,3>; rel=next'),
    'https://a/x?p=2,3',
  );
  assert.equal(nextLinkOf('<https://a/x>; rel=last'), undefined);
  assert.equal(nextLinkOf('<https://a/x?rel=next>; rel=last'), undefined);
  assert.equal(nextLinkOf('<https://a/x>; rel="first last"'), undefined);
  assert.equal(nextLinkOf('<https://a/x>; rel=nextpage'), undefined);
  assert.equal(nextLinkOf(undefined), undefined);
  assert.equal(nextLinkOf(null), undefined);
  assert.equal(nextLinkOf(''), undefined);
});

test('a Link header that may hide a next page is an error, never a complete list', () => {
  const format = { kind: 'format' };
  assert.throws(() => nextLinkOf(`<https://a/${'x'.repeat(9000)}>; rel=next`), format);
  assert.throws(() => nextLinkOf('rel=next'), format);
  assert.throws(() => nextLinkOf('https://a/x; rel="next"'), format);
  assert.throws(() => nextLinkOf('<>; rel=next'), format);
  assert.throws(() => nextLinkOf('<https://a/ x>; rel=next'), format);
  assert.throws(() => nextLinkOf('<https://a/x>; rel=last; rel=next, rel="next"'), format);
  assert.throws(() => nextLinkOf(42), format);
});

test('a list whose Link header cannot be read is an error (kind format), not complete', async (t) => {
  for (const link of [
    `<${'x'.repeat(9000)}>; rel=next`,
    '<https://a/x>; rel="next", rel=next',
    'garbage; rel=next',
  ]) {
    const srv = await server(t, { 'GET /api/v1/organizations': json([{ id: '1' }], { link }) });
    await assert.rejects(client(srv).list('/organizations'), { kind: 'format' }, link);
  }
  // A URL with a comma is followed, not cut.
  const paged = await server(t, {
    'GET /api/v1/organizations': (r) =>
      r.query.after
        ? json([{ id: '2' }])
        : json([{ id: '1' }], {
            link: `<${srv0(r)}/api/v1/organizations?after=1,2>; rel="next last"`,
          }),
  });
  const srv0 = () => paged.url;
  assert.deepEqual((await client(paged).list('/organizations')).items, [{ id: '1' }, { id: '2' }]);
});

test('the answer must be JSON (content-type), whatever the body', async (t) => {
  for (const type of ['text/html', 'text/plain; charset=utf-8', 'application/jsonx', undefined]) {
    const srv = await server(t, {
      'GET /api/v1/organizations': reply(200, '[]', type ? { 'content-type': type } : {}),
    });
    await assert.rejects(client(srv).list('/organizations'), { kind: 'format' }, String(type));
  }
  const ok = await server(t, {
    'GET /api/v1/organizations': reply(200, '[]', {
      'content-type': 'Application/JSON; charset=utf-8',
    }),
  });
  assert.deepEqual(await client(ok).list('/organizations'), { items: [], complete: true });
});

test('redirects: never followed to another domain nor over HTTP; the key not sent there', async (t) => {
  const other = await httpServer({ routes: { '/api/v1/organizations': json([]) } });
  t.after(() => other.close());
  const srv = await server(t, {
    'GET /api/v1/organizations': reply(307, '', { location: `${other.url}/api/v1/organizations` }),
  });
  await assert.rejects(client(srv).list('/organizations'), { kind: 'redirect' });
  assert.equal(other.requests.length, 0);
  // To a path of the same host not allowed: refused too.
  const s2 = await server(t, {
    'GET /api/v1/organizations': reply(302, '', { location: '/api/v1/devices/x/reboot' }),
  });
  await assert.rejects(client(s2).list('/organizations'), { kind: 'redirect' });
  assert.equal(s2.requests.length, 1);
});

test('a redirect on the same host and an allowed path is followed (3 at most)', async (t) => {
  const srv = await server(t, {
    'GET /api/v1/organizations': (r) =>
      r.query.moved
        ? json([{ id: '1' }])
        : reply(308, '', { location: '/api/v1/organizations?moved=1' }),
  });
  assert.equal((await client(srv).list('/organizations')).items.length, 1);
  const loop = await server(t, {
    'GET /api/v1/organizations': reply(302, '', { location: '/api/v1/organizations' }),
  });
  await assert.rejects(client(loop).list('/organizations'), { kind: 'redirect' });
  assert.equal(loop.requests.length, 4);
});

/** A fetch that redirects the first request to `location`; any other host answers 200. */
function redirecting(location, seen) {
  return async (url, init) => {
    seen.push({ url, auth: init?.headers?.authorization ?? init?.headers?.Authorization });
    if (seen.length === 1) return new Response(null, { status: 307, headers: { location } });
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  };
}

test('a redirect to a shard n<digits> of the same Meraki domain over HTTPS is followed', async () => {
  const seen = [];
  const fetch = redirecting('https://n123.meraki.com/api/v1/organizations', seen);
  const api = createMeraki({ base: 'https://api.meraki.com/api/v1', key: KEY, fetch });
  assert.deepEqual(await api.list('/organizations'), { items: [], complete: true });
  assert.deepEqual(
    seen.map((s) => s.url),
    ['https://api.meraki.com/api/v1/organizations', 'https://n123.meraki.com/api/v1/organizations'],
  );
  // The regional domains follow their own base.
  const ca = [];
  const canada = createMeraki({
    base: 'https://api.meraki.ca/api/v1',
    key: KEY,
    fetch: redirecting('https://n5.meraki.ca/api/v1/organizations', ca),
  });
  assert.equal((await canada.list('/organizations')).complete, true);
  assert.equal(ca.length, 2);
});

test('a redirect elsewhere is refused before anything is sent there', async () => {
  for (const location of [
    'https://n1.meraki.com.evil.tld/api/v1/organizations',
    'https://evilmeraki.com/api/v1/organizations',
    'https://nmeraki.com/api/v1/organizations',
    'https://n123.evilmeraki.com/api/v1/organizations',
    'https://x.n123.meraki.com/api/v1/organizations',
    'https://a.b.meraki.com/api/v1/organizations',
    'https://www.meraki.com/api/v1/organizations',
    'https://nabc.meraki.com/api/v1/organizations',
    'https://n.meraki.com/api/v1/organizations',
    'https://meraki.com/api/v1/organizations',
    'https://n123.meraki.com:8443/api/v1/organizations',
    'https://n123.meraki.com:443x/api/v1/organizations',
    'https://u:p@n123.meraki.com/api/v1/organizations',
    'https://u@n123.meraki.com/api/v1/organizations',
    'https://n123.meraki.com@evil.tld/api/v1/organizations',
    'http://n123.meraki.com/api/v1/organizations',
    'https://n123.meraki.com./api/v1/organizations',
    'https://n123.meraki.com/api/v1/organizations#frag',
    'https://n123.meraki.ca/api/v1/organizations',
    'https://10.0.0.1/api/v1/organizations',
    'https://[::1]/api/v1/organizations',
    'https://n123.meraki.com/api/v1/devices/x/reboot',
  ]) {
    const seen = [];
    const api = createMeraki({
      base: 'https://api.meraki.com/api/v1',
      key: KEY,
      fetch: redirecting(location, seen),
    });
    await assert.rejects(api.list('/organizations'), { kind: 'redirect' }, location);
    assert.equal(seen.length, 1, `nothing sent to ${location}`);
  }
  // Same host, other protocol: refused.
  const down = [];
  const plain = createMeraki({
    base: 'http://127.0.0.1:9/api/v1',
    key: KEY,
    fetch: redirecting('https://127.0.0.1:9/api/v1/organizations', down),
  });
  await assert.rejects(plain.list('/organizations'), { kind: 'redirect' });
  assert.equal(down.length, 1);
  // The canadian base does not follow the global domain.
  const seen = [];
  const canada = createMeraki({
    base: 'https://api.meraki.ca/api/v1',
    key: KEY,
    fetch: redirecting('https://n5.meraki.com/api/v1/organizations', seen),
  });
  await assert.rejects(canada.list('/organizations'), { kind: 'redirect' });
  assert.equal(seen.length, 1);
});

test('an answer too large is cut before it is read whole (declared or streamed)', async (t) => {
  let written = 0;
  const big = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    const chunk = Buffer.alloc(64 * 1024, 0x20);
    const pump = () => {
      while (written < 64 * 1024 * 1024) {
        written += chunk.length;
        if (!res.write(chunk)) return res.once('drain', pump);
      }
      res.end();
      return undefined;
    };
    res.on('close', () => {});
    pump();
  });
  big.on('clientError', (e, s) => s.destroy());
  const port = await listen(big);
  t.after(async () => {
    big.closeAllConnections();
    await closed(big);
  });
  const api = createMeraki({ base: `http://127.0.0.1:${port}/api/v1`, key: KEY });
  await assert.rejects(api.list('/organizations'), { kind: 'size' });
  assert.ok(written < 32 * 1024 * 1024, `stopped early (${written} bytes)`);
  const declared = await server(t, {
    'GET /api/v1/organizations': reply(200, '[]', {
      'content-type': 'application/json',
      'content-length': String(5 * 1024 * 1024),
    }),
  });
  await assert.rejects(client(declared).list('/organizations'), (e) =>
    ['size', 'network'].includes(e.kind),
  );
});

test('silent server: timeout; a stalled body: cut by the idle delay; not JSON: format', async (t) => {
  const silent = await server(t, { 'GET /api/v1/organizations': 'silent' });
  const t0 = performance.now();
  await assert.rejects(
    client(silent, { timeouts: { request: 300, idle: 200 } }).list('/organizations'),
    { kind: 'timeout' },
  );
  assert.ok(performance.now() - t0 < 2000);
  const stall = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('[');
  });
  const port = await listen(stall);
  t.after(async () => {
    stall.closeAllConnections();
    await closed(stall);
  });
  await assert.rejects(
    createMeraki({
      base: `http://127.0.0.1:${port}/api/v1`,
      key: KEY,
      timeouts: { request: 5000, idle: 200 },
    }).list('/organizations'),
    { kind: 'timeout' },
  );
  // Headers, then no byte of the body: the idle delay cuts it, not the whole delay.
  const mute = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.flushHeaders();
  });
  const mutePort = await listen(mute);
  t.after(async () => {
    mute.closeAllConnections();
    await closed(mute);
  });
  const t1 = performance.now();
  await assert.rejects(
    createMeraki({
      base: `http://127.0.0.1:${mutePort}/api/v1`,
      key: KEY,
      timeouts: { request: 10_000, idle: 200 },
    }).list('/organizations'),
    { kind: 'timeout' },
  );
  assert.ok(performance.now() - t1 < 5000, 'cut by the idle delay');
  const html = await server(t, { 'GET /api/v1/organizations': reply(200, '<html>') });
  await assert.rejects(client(html).list('/organizations'), { kind: 'format' });
  const notList = await server(t, { 'GET /api/v1/organizations': json({ errors: [] }) });
  await assert.rejects(client(notList).list('/organizations'), { kind: 'format' });
});

test('stopped: the signal aborts a request in flight; nothing sent once aborted', async (t) => {
  const srv = await server(t, { 'GET /api/v1/organizations': 'silent' });
  const ctrl = new AbortController();
  const p = client(srv, { signal: ctrl.signal }).list('/organizations');
  setTimeout(() => ctrl.abort(), 50);
  await assert.rejects(p, { kind: 'aborted' });
  const n = srv.requests.length;
  await assert.rejects(client(srv, { signal: ctrl.signal }).list('/organizations'), {
    kind: 'aborted',
  });
  assert.equal(srv.requests.length, n);
  await assert.rejects(
    createMeraki({ base: 'http://127.0.0.1:1/api/v1', key: KEY }).list('/organizations'),
    { kind: 'network' },
  );
  assert.ok(new MerakiError('x', 'y') instanceof Error);
});

test('readers: organizations, networks, devices, clients, bounded and strict', () => {
  assert.deepEqual(
    organizationsOf([
      { id: '1', name: 'A', api: { enabled: false } },
      { id: 'a:b' },
      null,
      { id: 2 },
    ]),
    [{ id: '1', name: 'A', apiEnabled: false }],
  );
  assert.deepEqual(networksOf([{ id: 'N_1', name: 'x\u0007y', productTypes: ['wireless', 3] }]), [
    { id: 'N_1', name: 'x y', productTypes: ['wireless'] },
  ]);
  const { devices, unnamed } = devicesOf([
    { serial: 'Q2XX-AAAA-0001', status: 'online', productType: 'wireless', network: { id: 'N_1' } },
    { serial: 'Q2XX-AAAA-0001', status: 'offline' },
    { serial: 'bad serial', status: 'online' },
    { serial: 'Q2XX-AAAA-0002', status: 'weird' },
    'x',
  ]);
  assert.equal(unnamed, 3);
  assert.equal(devices[0].serial, 'q2xx-aaaa-0001');
  assert.equal(devices[1].status, undefined);
  assert.equal(onlineOf('alerting'), 1);
  assert.equal(onlineOf('dormant'), 0);
  assert.equal(onlineOf(undefined), undefined);
  const c = clientsOf([
    { mac: 'AA:BB:CC:00:00:01', status: 'Online', description: 'Phone' },
    { mac: 'aa:bb:cc:00:00:02', status: 'Offline' },
    { mac: 'aa:bb:cc:00:00:03' },
    { mac: 'ff:ff:ff:ff:ff:ff', status: 'Online' },
    { status: 'Online' },
  ]);
  assert.deepEqual([...c.online.keys()], ['aabbcc000001']);
  assert.equal(c.online.get('aabbcc000001'), 'Phone');
  assert.equal(c.unreadable, 3);
  // No prototype pollution from an answer.
  clientsOf(
    JSON.parse('[{"__proto__":{"polluted":1},"mac":"aa:bb:cc:00:00:04","status":"Online"}]'),
  );
  assert.equal({}.polluted, undefined);
});
