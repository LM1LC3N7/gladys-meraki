// -----------------------------------------------------------------------------
// A simulated Meraki Dashboard API v1 on 127.0.0.1 (the kit's httpServer),
// written from the official OpenAPI spec (1.77.0): the four GET routes the
// integration reads, Bearer key checked (401 otherwise), pages by `Link`
// headers, failures on demand (`srv.fail[path] = reply(429, ...)`).
// The key is built at run time (never a key in the format of the service
// written in the repository).
// -----------------------------------------------------------------------------

import { httpServer, reply } from '../kit/http.mjs';

/** A test key, built at run time: 40 characters, not a real one. */
export const KEY = ['test', 'key', 'not', 'real'].join('-').padEnd(40, 'x');
export const OTHER_KEY = ['other', 'key'].join('-').padEnd(40, 'y');
export const ORG = '549236';
export const MAC1 = 'aabbcc000001';
export const MAC2 = 'aabbcc000002';
export const MAC3 = 'aabbcc000003';
const colons = (hex) => hex.match(/../g).join(':');

export const defaultState = () => ({
  orgs: [{ id: ORG, name: 'Home org', api: { enabled: true } }],
  networks: [
    { id: 'N_100', organizationId: ORG, name: 'Home', productTypes: ['wireless', 'switch'] },
    { id: 'N_200', organizationId: ORG, name: 'Office', productTypes: ['wireless'] },
    { id: 'L_300', organizationId: ORG, name: 'Cameras', productTypes: ['camera'] },
  ],
  devices: [
    {
      serial: 'Q2XX-AAAA-0001',
      name: 'AP living',
      productType: 'wireless',
      status: 'online',
      network: { id: 'N_100' },
      mac: '00:18:0a:00:00:01',
    },
    {
      serial: 'Q2XX-AAAA-0002',
      name: 'AP office',
      productType: 'wireless',
      status: 'alerting',
      network: { id: 'N_200' },
    },
    {
      serial: 'Q2SW-BBBB-0001',
      name: 'Switch',
      productType: 'switch',
      status: 'offline',
      network: { id: 'N_100' },
    },
  ],
  clients: {
    N_100: [
      { id: 'k1', mac: colons(MAC1), description: 'Phone A', status: 'Online' },
      { id: 'k2', mac: 'aa:bb:cc:00:00:99', description: 'TV', status: 'Online' },
    ],
    N_200: [{ id: 'k3', mac: 'aa:bb:cc:00:00:98', description: null, status: 'Online' }],
    L_300: [],
  },
});

export async function fakeMeraki({ state = defaultState(), pageSize = 0, key = KEY } = {}) {
  const fail = {};
  const authorized = (r) => r.headers.authorization === `Bearer ${srv.key}`;
  /** A list, cut in pages of `srv.pageSize` (0: one page) with `Link: <…>; rel=next`. */
  const list = (r, items) => {
    if (!authorized(r)) return reply(401, { errors: ['Invalid API key'] });
    const failure = srv.fail[r.path];
    if (failure) return typeof failure === 'function' ? failure(r) : failure;
    const size = srv.pageSize;
    if (!size) return items;
    const start = Number(r.query.startingAfter ?? 0);
    const page = items.slice(start, start + size);
    const headers = {};
    if (start + size < items.length) {
      const next = new URL(`${srv.url}${r.path}`);
      for (const [k, v] of Object.entries(r.query)) next.searchParams.set(k, v);
      next.searchParams.set('startingAfter', String(start + size));
      headers.link = `<${next.href}>; rel=first, <${next.href}>; rel=next`;
    }
    return reply(200, JSON.stringify(page), { 'content-type': 'application/json', ...headers });
  };
  const routes = {
    'GET /api/v1/organizations': (r) => list(r, srv.state.orgs),
  };
  const srv = await httpServer({ routes });
  Object.assign(srv, { state, pageSize, key, fail, base: `${srv.url}/api/v1` });
  // Dynamic routes: every org and network of the state.
  srv.routes = new Proxy(routes, {
    get(target, name) {
      if (name in target) return target[name];
      const m = /^GET \/api\/v1\/(organizations|networks)\/([^/]+)\/(.+)$/.exec(String(name));
      if (!m) return undefined;
      const [, scope, id, rest] = m;
      if (scope === 'organizations' && rest === 'networks') {
        return (r) => list(r, srv.state.networks);
      }
      if (scope === 'organizations' && rest === 'devices/availabilities') {
        return (r) => list(r, srv.state.devices);
      }
      if (scope === 'networks' && rest === 'clients') {
        return (r) => list(r, srv.state.clients[id] ?? []);
      }
      return undefined;
    },
  });
  /** Requests of a kind: 'orgs', 'networks', 'devices', 'clients' (or a path). */
  srv.asked = (what) =>
    srv.requests.filter((r) =>
      what === 'orgs'
        ? r.path === '/api/v1/organizations'
        : what === 'networks'
          ? r.path.endsWith('/networks')
          : what === 'devices'
            ? r.path.endsWith('/devices/availabilities')
            : what === 'clients'
              ? r.path.endsWith('/clients')
              : r.path === what,
    ).length;
  return srv;
}

export { reply };
