// -----------------------------------------------------------------------------
// The configuration of the manifest `config_schema`, normalized. Nothing here
// talks to the network.
// -----------------------------------------------------------------------------

import { AWAY_DELAY, LANGUAGES, LIMITS, POLL_INTERVAL, REGIONS } from './constants.js';

/** Defaults, mirrored by the manifest (checked by test/manifest.test.js). */
export const DEFAULT_CONFIG = {
  region: 'global',
  organization_id: '',
  networks: '',
  tracked_macs: '',
  away_delay: AWAY_DELAY.default,
  poll_interval: POLL_INTERVAL.default,
  language: 'fr',
};

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const KEY = /^[A-Za-z0-9_-]+$/;
/** An organization or network id of the API: letters, digits, `_` and `-` only. */
export const ID = /^[0-9A-Za-z_-]{1,40}$/;

/** The API key: printable, bounded, nothing but letters, digits, `_` and `-`. */
function keyOf(raw) {
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (key === '') return { error: 'no-key' };
  if (
    CONTROL.test(key) ||
    !KEY.test(key) ||
    key.length < LIMITS.keyLength.min ||
    key.length > LIMITS.keyLength.max
  ) {
    return { error: 'bad-key' };
  }
  return { key };
}

/** The organization id typed (optional): the id of the Dashboard, never a name. */
function organizationOf(raw) {
  const text = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' ? String(raw) : '';
  if (text === '') return {};
  if (!ID.test(text)) return { error: 'bad-organization' };
  return { organizationId: text };
}

/**
 * The networks chosen (optional): network ids (`N_…`, `L_…`) or exact names,
 * separated by commas or new lines, 10 at most. A name is matched without
 * case. An entry with a control character refuses the list.
 */
export function parseNetworks(raw) {
  const text = typeof raw === 'string' ? raw : '';
  if (text.length > 4000) return { networks: [], error: 'too-many-networks' };
  const entries = text
    .split(/[,;\n]+/)
    .map((e) => e.trim())
    .filter(Boolean);
  const out = [];
  for (const [i, entry] of entries.entries()) {
    if (CONTROL.test(entry) || entry.length > 128) {
      return { networks: [], error: 'bad-network', at: i + 1 };
    }
    if (!out.includes(entry)) out.push(entry);
  }
  if (out.length > LIMITS.clientNetworks) return { networks: [], error: 'too-many-networks' };
  return { networks: out };
}

/**
 * A MAC address in any usual writing (`aa:bb:cc:dd:ee:ff`, `AA-BB-…`,
 * `aabb.ccdd.eeff`, `aabbccddeeff`) as 12 small hex digits; undefined when it
 * is not one, or is a group address (broadcast, multicast) or all zeros.
 */
export function macOf(raw) {
  if (typeof raw !== 'string') return undefined;
  const text = raw.trim().toLowerCase();
  let hex;
  if (/^[0-9a-f]{2}([:-])[0-9a-f]{2}(\1[0-9a-f]{2}){4}$/.test(text))
    hex = text.replace(/[:-]/g, '');
  else if (/^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/.test(text)) hex = text.replace(/\./g, '');
  else if (/^[0-9a-f]{12}$/.test(text)) hex = text;
  else return undefined;
  if (hex === '000000000000') return undefined;
  if (parseInt(hex.slice(0, 2), 16) & 0x01) return undefined;
  return hex;
}

/** 12 hex digits written `aa:bb:cc:dd:ee:ff`. */
export const macText = (hex) => hex.match(/../g).join(':');

/**
 * The tracked MAC addresses, separated by commas, semicolons, spaces or new
 * lines; duplicates dropped. An entry that is not a MAC address refuses the
 * whole list (its position is said, never its text).
 * @returns {{ macs: string[], error?: string, at?: number }}
 */
export function parseMacs(raw) {
  const text = typeof raw === 'string' ? raw : '';
  if (text.length > 4000) return { macs: [], error: 'too-many-macs' };
  const entries = text.split(/[\s,;]+/).filter(Boolean);
  const macs = [];
  for (const [i, entry] of entries.entries()) {
    const mac = macOf(entry);
    if (!mac) return { macs: [], error: 'bad-mac', at: i + 1 };
    if (!macs.includes(mac)) macs.push(mac);
  }
  if (macs.length > LIMITS.trackedMacs) return { macs: [], error: 'too-many-macs' };
  return { macs };
}

const bounded = (raw, { min, max, default: fallback }) => {
  if (raw === '' || raw === null || raw === undefined || typeof raw === 'boolean') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(Math.max(min, Math.min(max, n))) : fallback;
};

/**
 * @returns {{ key: string, region: string, base: string, organizationId?: string,
 *   networks: string[], macs: string[], error?: string, errorAt?: number,
 *   awayDelay: number, pollInterval: number, language: 'fr'|'en' }}
 */
export function normalizeConfig(raw = {}) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const region = Object.hasOwn(REGIONS, c.region) ? c.region : DEFAULT_CONFIG.region;
  const access = keyOf(c.api_key);
  const org = organizationOf(c.organization_id);
  const nets = parseNetworks(c.networks);
  const tracked = parseMacs(c.tracked_macs);
  const error = access.error ?? org.error ?? nets.error ?? tracked.error;
  return {
    key: access.error ? '' : access.key,
    region,
    base: REGIONS[region],
    organizationId: org.organizationId,
    networks: nets.networks,
    macs: tracked.macs,
    error,
    errorAt: error === 'bad-mac' ? tracked.at : error === 'bad-network' ? nets.at : undefined,
    awayDelay: bounded(c.away_delay, AWAY_DELAY),
    pollInterval: bounded(c.poll_interval, POLL_INTERVAL),
    language: LANGUAGES.includes(c.language) ? c.language : DEFAULT_CONFIG.language,
  };
}

/** Two configurations that run the same way (a reconnection to Gladys keeps everything). */
export const sameConfig = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The parts of the configuration that make another session (key, region, organization). */
export const sameSession = (a, b) =>
  a.key === b.key &&
  a.region === b.region &&
  a.organizationId === b.organizationId &&
  !a.error &&
  !b.error;
