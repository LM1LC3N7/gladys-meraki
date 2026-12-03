// -----------------------------------------------------------------------------
// Constants of the Cisco Meraki integration: API bases, routes, timings,
// limits, keys. The API is the official Meraki Dashboard API v1
// (https://developer.cisco.com/meraki/api-v1/, OpenAPI spec 1.77.0 read on
// 2026-12-03): HTTPS, `Authorization: Bearer <key>`, 10 requests per second
// per organization, 429 with `Retry-After` (seconds), pages by `Link` headers.
// -----------------------------------------------------------------------------

/** The Dashboard of each region (getting started page of the API). */
export const REGIONS = Object.freeze({
  global: 'https://api.meraki.com/api/v1',
  canada: 'https://api.meraki.ca/api/v1',
  china: 'https://api.meraki.cn/api/v1',
  india: 'https://api.meraki.in/api/v1',
  fedramp: 'https://api.gov-meraki.com/api/v1',
});

/** The device types in the external ids: `ext:<selector>:<type>:<id>` (forever). */
export const DEVICE_TYPES = {
  ORG: 'meraki-org',
  NETWORK: 'meraki-network',
  DEVICE: 'meraki-device',
  CLIENT: 'meraki-client',
};

/**
 * The ONLY routes this integration ever asks for, all GET (read only): never
 * a configuration, a reboot nor any other method. The client refuses any
 * other path before sending.
 */
export const ROUTES = Object.freeze({
  organizations: /^\/organizations$/,
  networks: /^\/organizations\/[0-9A-Za-z_-]{1,40}\/networks$/,
  availabilities: /^\/organizations\/[0-9A-Za-z_-]{1,40}\/devices\/availabilities$/,
  clients: /^\/networks\/[0-9A-Za-z_-]{1,40}\/clients$/,
});

/** Product types read for the device list: access points and switches. */
export const PRODUCT_TYPES = { AP: 'wireless', SWITCH: 'switch' };

/** Refresh interval (seconds). */
export const POLL_INTERVAL = { min: 60, max: 3600, default: 120 };

/** A tracked client not seen for this long is away (minutes). */
export const AWAY_DELAY = { min: 0, max: 60, default: 5 };

/** The client lists cover the clients seen in this window (seconds), online ones only. */
export const CLIENTS_TIMESPAN = 3600;

export const LANGUAGES = ['fr', 'en'];

export const FEATURES = {
  // Organization
  APS_ONLINE: 'aps_online',
  SWITCHES_ONLINE: 'switches_online',
  CLIENTS: 'clients',
  // Network
  NETWORK_CLIENTS: 'clients',
  // Access point or switch
  ONLINE: 'online',
  // Tracked client
  PRESENCE: 'presence',
};

export const ACTIONS = {
  TEST: 'test_connection',
};

export const TIMINGS = {
  /** A whole request (headers and body). */
  requestTimeout: 20_000,
  /** No byte for this long once the body has started: the request is cut. */
  idleTimeout: 8000,
  /**
   * Two requests start at least this far apart, one at a time: 4 per second
   * at most, under the 10 per second per organization of the API (the same
   * key may be used by other tools).
   */
  spacing: 250,
  /** 429 / 5xx: pause bounds. */
  rateLimitMin: 60_000,
  rateLimitMax: 6 * 3_600_000,
  /** Other failures: back-off bounds. */
  retryMin: 60_000,
  retryMax: 30 * 60_000,
  /** /data: one read at a time, each bounded; unreadable: read again every 10 s. */
  dataWait: 2000,
  dataRetry: 10_000,
  /** The time of the last read written to /data at most this often. */
  attemptWriteEvery: 60_000,
  /** getConfig() failing: tried again after these delays, then every minute. */
  configRetry: [5000, 15_000, 30_000, 60_000],
  /** Test button: its last result given again within this delay. */
  testSpacing: 10_000,
  /** An unchanged state sent again this often (it stays recently dated in Gladys). */
  stateHeartbeat: 30 * 60_000,
};

export const LIMITS = {
  /** One page of an answer: cut before it is read whole beyond this. */
  pageBytes: 4 * 1024 * 1024,
  /** The Link header looked at. */
  linkLength: 8192,
  /** Redirects followed (to the same Meraki domain only). */
  redirects: 3,
  /** Pages of one list. */
  pages: 5,
  /** Entries per page asked. */
  perPage: { organizations: 1000, networks: 1000, availabilities: 1000, clients: 1000 },
  /** Organizations, networks, devices and online clients kept from one read. */
  organizations: 1000,
  networks: 5000,
  devices: 5000,
  clientsPerNetwork: 5000,
  /** Networks whose clients are read (one request each, or more for pages). */
  clientNetworks: 10,
  /** Access points and switches published as devices (the others counted only). */
  deviceObjects: 128,
  /** MAC addresses the user can track. */
  trackedMacs: 32,
  /** States sent to Gladys per minute (the host API takes 300). */
  statesPerMinute: 240,
  /** Names shown. */
  nameLength: 64,
  /** API key length bounds. */
  keyLength: { min: 20, max: 128 },
};
