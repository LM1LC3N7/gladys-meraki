// -----------------------------------------------------------------------------
// The client of the Meraki Dashboard API v1, READ ONLY: GET on the four
// routes of `ROUTES` only (organizations, networks, device availabilities,
// network clients); any other path is refused before a byte leaves.
//
// - The key travels in the `Authorization: Bearer` header only, to the base
//   of the region and, on a redirect, to a shard `n<digits>` of the same Meraki domain
//   over HTTPS only (`n123.meraki.com` for `api.meraki.com`), never elsewhere.
//   It is never in a URL, an error nor a log.
// - One request at a time: `gate()` (given by the app) spaces them.
// - Every answer is bounded: whole time, idle time once the body started,
//   size (cut before it is read whole), pages (`Link: <…>; rel=next`, same
//   origin and path only).
// - Errors carry a kind, never the URL nor the key: 401 `unauth`, 403
//   `forbidden`, 404 `notfound`, 429 `rate` (Retry-After), 5xx `server`,
//   other `http`, `redirect`, `format`, `size`, `timeout`, `network`,
//   `aborted`, `route`.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';
import { LIMITS, ROUTES, TIMINGS } from './constants.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/** The User-Agent of this integration (its version read from package.json). */
export const USER_AGENT = `gladys-meraki/${pkg.version} (+https://github.com/LM1LC3N7/gladys-meraki)`;

export class MerakiError extends Error {
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = 'MerakiError';
    this.kind = kind;
    Object.assign(this, extra);
  }
}

/** A path of the API this client may ask for (relative to the base). */
export const allowedPath = (path) =>
  typeof path === 'string' && Object.values(ROUTES).some((re) => re.test(path));

/**
 * `Retry-After` in ms: seconds, or an HTTP date read against the answer's own
 * `Date` (never the local clock); undefined when unreadable.
 */
export function retryAfterOf(value, dateHeader) {
  if (typeof value !== 'string' || value.length > 64) return undefined;
  const text = value.trim();
  if (/^\d{1,7}$/.test(text)) return Number(text) * 1000;
  const at = Date.parse(text);
  const now = Date.parse(dateHeader ?? '');
  if (!Number.isFinite(at) || !Number.isFinite(now)) return undefined;
  return Math.max(0, at - now);
}

/**
 * The `rel=next` link of a `Link` header: undefined when the header is absent
 * or has no next page; throws a `format` error when it cannot be read with
 * certainty (too long, a `rel` naming `next` without a usable link): a list is
 * never taken for complete on a header that might hide a next page.
 */
export function nextLinkOf(header) {
  if (header === null || header === undefined || header === '') return undefined;
  const unreadable = () => new MerakiError('format', 'next page not understood');
  if (typeof header !== 'string' || header.length > LIMITS.linkLength) throw unreadable();
  // Links are cut at `<…>`, never at a comma (a URL may hold one).
  const links = [...header.matchAll(/<([^<>]*)>([^<]*)/g)];
  let found;
  let usable = 0;
  for (const [, url, rest] of links) {
    const rel = /;\s*rel\s*=\s*(?:"([^"]*)"|([^\s;,"]+))/i.exec(rest);
    const tokens = (rel?.[1] ?? rel?.[2] ?? '').toLowerCase().split(/\s+/);
    if (!tokens.includes('next')) continue;
    if (url.trim() === '' || /\s/.test(url.trim())) throw unreadable();
    usable += 1;
    found ??= url.trim();
  }
  // Every `rel` that names `next` (outside the URLs) must have given a link.
  const named = header
    .replace(/<[^<>]*>/g, '<>')
    .match(/rel\s*=\s*(?:"[^"]*\bnext\b[^"]*"|[^\s;,"]*\bnext\b)/gi);
  if ((named?.length ?? 0) !== usable) throw unreadable();
  return found;
}

function queryOf(query = {}) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (Array.isArray(value)) for (const v of value) params.append(`${name}[]`, String(v));
    else if (value !== undefined) params.append(name, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

/**
 * @param {{ base: string, key: string, signal?: AbortSignal, gate?: () => Promise<void>,
 *   fetch?: typeof fetch, timeouts?: { request?: number, idle?: number } }} options
 */
export function createMeraki({
  base,
  key,
  signal,
  gate = async () => {},
  fetch: fetchFn = globalThis.fetch,
  timeouts = {},
}) {
  const root = new URL(base);
  const basePath = root.pathname.replace(/\/$/, '');
  // `api.meraki.com` -> `meraki.com`; a redirect may go to `n<digits>.meraki.com` (the
  // shards the Meraki documentation names) over HTTPS, nowhere else.
  const domain = root.hostname.replace(/^api\./, '');
  const shard = new RegExp(`^n\\d{1,6}\\.${domain.replace(/[.\\^$*+?()[\]{}|]/g, '\\$&')}$`);
  const requestTimeout = timeouts.request ?? TIMINGS.requestTimeout;
  const idleTimeout = timeouts.idle ?? TIMINGS.idleTimeout;

  /** The route part of a URL of this API, or undefined when it is not one. */
  const routeOf = (url, { redirect = false } = {}) => {
    if (url.protocol !== root.protocol || url.username || url.password || url.hash)
      return undefined;
    const sameHost = url.host === root.host;
    const sameDomain =
      redirect && url.protocol === 'https:' && shard.test(url.hostname) && !url.port;
    if (!sameHost && !sameDomain) return undefined;
    if (!url.pathname.startsWith(`${basePath}/`)) return undefined;
    const path = url.pathname.slice(basePath.length);
    return allowedPath(path) ? path : undefined;
  };

  async function readBody(res, ctrl) {
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > LIMITS.pageBytes) {
      throw new MerakiError('size', 'answer too large');
    }
    if (!res.body) return '';
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    let idle;
    const arm = () => {
      clearTimeout(idle);
      idle = setTimeout(
        () => ctrl.abort(new MerakiError('timeout', 'answer stalled')),
        idleTimeout,
      );
    };
    arm();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > LIMITS.pageBytes) throw new MerakiError('size', 'answer too large');
        chunks.push(value);
        arm();
      }
    } finally {
      clearTimeout(idle);
      reader.cancel().catch(() => {});
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  /** One GET of an allowed URL (redirects to the same Meraki domain followed). */
  async function getPage(first) {
    let url = first;
    for (let hop = 0; ; hop += 1) {
      await gate();
      if (signal?.aborted) throw new MerakiError('aborted', 'stopped');
      const ctrl = new AbortController();
      const onAbort = () => ctrl.abort(new MerakiError('aborted', 'stopped'));
      signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(
        () => ctrl.abort(new MerakiError('timeout', 'no answer in time')),
        requestTimeout,
      );
      try {
        let res;
        try {
          res = await fetchFn(url.href, {
            method: 'GET',
            headers: {
              accept: 'application/json',
              authorization: `Bearer ${key}`,
              'user-agent': USER_AGENT,
            },
            redirect: 'manual',
            signal: ctrl.signal,
          });
        } catch (err) {
          if (ctrl.signal.reason instanceof MerakiError) throw ctrl.signal.reason;
          throw new MerakiError(
            'network',
            `unreachable (${err?.cause?.code ?? err?.name ?? 'error'})`,
          );
        }
        const status = res.status;
        if (status >= 300 && status < 400) {
          res.body?.cancel().catch(() => {});
          const location = res.headers.get('location');
          let next;
          try {
            next = location && location.length <= 2048 ? new URL(location, url) : undefined;
          } catch {
            next = undefined;
          }
          if (!next || hop >= LIMITS.redirects || !routeOf(next, { redirect: true })) {
            throw new MerakiError('redirect', `redirected (HTTP ${status})`);
          }
          url = next;
          continue;
        }
        if (status < 200 || status >= 300) {
          res.body?.cancel().catch(() => {});
          if (status === 401) throw new MerakiError('unauth', 'key not taken (HTTP 401)');
          if (status === 403) throw new MerakiError('forbidden', 'not allowed (HTTP 403)');
          if (status === 404) throw new MerakiError('notfound', 'not found (HTTP 404)');
          if (status === 429) {
            throw new MerakiError('rate', 'too many requests (HTTP 429)', {
              retryAfter: retryAfterOf(res.headers.get('retry-after'), res.headers.get('date')),
            });
          }
          if (status >= 500) {
            throw new MerakiError('server', `error of the Dashboard (HTTP ${status})`, {
              retryAfter: retryAfterOf(res.headers.get('retry-after'), res.headers.get('date')),
            });
          }
          throw new MerakiError('http', `HTTP ${status}`);
        }
        const type = res.headers.get('content-type') ?? '';
        if (!/^application\/json\b/i.test(type)) {
          res.body?.cancel().catch(() => {});
          throw new MerakiError('format', 'answer not JSON');
        }
        let text;
        try {
          text = await readBody(res, ctrl);
        } catch (err) {
          if (err instanceof MerakiError) throw err;
          if (ctrl.signal.reason instanceof MerakiError) throw ctrl.signal.reason;
          throw new MerakiError('network', 'answer cut');
        }
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          throw new MerakiError('format', 'answer not understood');
        }
        return { json, link: res.headers.get('link'), url };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
    }
  }

  return {
    /**
     * A list route, page after page (`rel=next`, same origin and path), at
     * most `LIMITS.pages` pages and `maxItems` entries. `complete` is false
     * when a page is left (more pages, or more entries than kept).
     * @returns {Promise<{ items: object[], complete: boolean }>}
     */
    async list(path, query = {}, { maxItems = Infinity } = {}) {
      if (!allowedPath(path)) throw new MerakiError('route', 'route not allowed');
      let url = new URL(`${basePath}${path}${queryOf(query)}`, root);
      const items = [];
      for (let page = 1; ; page += 1) {
        const { json, link, url: answered } = await getPage(url);
        if (!Array.isArray(json)) throw new MerakiError('format', 'answer not a list');
        for (const item of json) {
          if (items.length >= maxItems) return { items, complete: false };
          items.push(item);
        }
        const next = nextLinkOf(link);
        if (next === undefined) return { items, complete: true };
        let nextUrl;
        try {
          nextUrl = new URL(next, answered);
        } catch {
          throw new MerakiError('format', 'next page not understood');
        }
        // The next page of the same list only, on the host that answered.
        if (
          nextUrl.origin !== answered.origin ||
          nextUrl.pathname !== answered.pathname ||
          !routeOf(nextUrl, { redirect: nextUrl.host !== root.host })
        ) {
          throw new MerakiError('format', 'next page elsewhere');
        }
        if (page >= LIMITS.pages) return { items, complete: false };
        url = nextUrl;
      }
    },
  };
}
