// -----------------------------------------------------------------------------
// The integration: one Meraki organization, read through the official
// Dashboard API v1 (cloud, HTTPS, an API key), READ ONLY (GET only): the
// access points and switches online, the clients online in the networks
// read, and the presence of the MAC addresses the user chose to track.
//
// Each read, at the interval (120 s by default), one request at a time, at
// least 250 ms apart (4 per second at most, under the 10 per second per
// organization of the API):
//   1. GET /organizations                      the main read: the key works
//   2. GET /organizations/{id}/networks        secondary
//   3. GET /organizations/{id}/devices/availabilities   secondary
//   4. GET /networks/{id}/clients, per network read (10 at most), secondary
// A secondary read that fails leaves its values unknown, never stops the
// others; a 429 or a 5xx anywhere pauses every read (bounded, in /data) and
// ends the cycle.
//
// Access: the key of the configuration, in the Authorization header only.
// Refused (HTTP 401 on GET /organizations only): kept as two 8-bit salted
// marks in /data, never tried again alone (another key saved, or the Test
// button, try again); in this process the refused key itself is compared,
// so another key is always tried. A 401/403 anywhere else, an answer not
// understood: never a refusal.
//
// Presence: a tracked address listed online in the client lists is present
// (1); not listed in COMPLETE lists for longer than the away delay (5 min by
// default), away (0). An incomplete list (a network not read, more pages, an
// entry not readable, more than 10 networks), a list not read, the first
// minutes after a start: unknown, nothing published.
//
// Clocks: wall time only for /data; monotonic for every decision.
// -----------------------------------------------------------------------------

import { DEVICE_TRANSPORTS, createLogger } from '@gladysassistant/integration-sdk';
import { normalizeConfig, sameConfig, sameSession } from './config.js';
import { CLIENTS_TIMESPAN, FEATURES, LIMITS, PRODUCT_TYPES, TIMINGS } from './constants.js';
import { buildDevice, idsOf, parseExternalId } from './devices.js';
import { T, word } from './i18n.js';
import { MerakiError, createMeraki } from './meraki.js';
import { clientsOf, devicesOf, networksOf, onlineOf, organizationsOf } from './model.js';
import { emptyMemory, fileStore, keyMarks, newSalt, normalizeMemory } from './store.js';

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

/** A 429 or a 5xx: every read waits. */
export const pausing = (err) => err?.kind === 'rate' || err?.kind === 'server';

/** Errors that end a whole read (nothing more is asked in this cycle). */
const ends = (err) => err?.kind === 'aborted' || pausing(err);

const emptyRead = () => ({
  org: undefined,
  orgs: [],
  networks: undefined,
  networksError: undefined,
  devices: undefined,
  devicesError: undefined,
  chosen: [],
  selection: { complete: true },
  clients: new Map(),
  clientsError: undefined,
});

export class MerakiApp {
  constructor({
    gladys,
    logger = createLogger({ name: 'meraki' }),
    store = fileStore(),
    now = Date.now,
    mono = () => performance.now(),
    timers = globalThis,
    fetch,
    base,
    timeouts,
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.store = store;
    this.now = now;
    this.mono = mono;
    this.timers = timers;
    this.fetch = fetch;
    /** For the tests only: another API base than the region's. */
    this.baseOverride = base;
    this.timeouts = timeouts;
    this.raw = {};
    this.config = normalizeConfig();
    this.memory = emptyMemory();
    /** 'unloaded' | 'loaded' | 'unreadable' */
    this.memoryState = 'unloaded';
    this.generation = 0;
    this.started = false;
    this.closed = false;
    this.connectSeq = 0;
    this.configFailures = 0;
    this.configTimer = undefined;
    this.memoryTimer = undefined;
    // Session of the loop (reset at each start).
    this.abort = new AbortController();
    this.online = false;
    this.lastError = undefined;
    this.failures = 0;
    this.reading = false;
    this.readTimer = undefined;
    this.lastReadMono = -Infinity;
    this.lastRequestMono = -Infinity;
    /** Spacing waits pending: { timer, resolve } (ended by stop()). */
    this.gates = new Set();
    this.blocked = false;
    /** The key refused in this process (memory only, never written): another one is always tried. */
    this.refusedKey = undefined;
    this.pauseEnd = -Infinity;
    // What was read.
    this.read = emptyRead();
    this.readAt = -Infinity;
    /** mac -> monotonic time it was last seen; and when the first complete client lists were read. */
    this.lastSeen = new Map();
    this.firstClientsAt = undefined;
    /** Names seen for the tracked addresses (Discovery only). */
    this.clientNames = new Map();
    // Gladys side.
    this.created = new Set();
    this.discoveredKey = undefined;
    this.transports = new Map();
    this.lastStatus = undefined;
    this.published = new Map();
    this.stateWindow = [];
    this.stateCursor = 0;
    this.lastTest = undefined;
    this.lastAttemptSaved = -Infinity;
  }

  /** A timer of the app: never armed for an endless or a negative delay. */
  later(ms, fn) {
    const delay = Number.isFinite(ms) ? clamp(ms, 0, TIMINGS.rateLimitMax) : TIMINGS.retryMax;
    return this.timers.setTimeout(fn, delay);
  }

  // --- /data ---------------------------------------------------------------------

  /** A promise bounded in time: a slow /data never holds what waits on it. */
  bounded(promise, ms) {
    return new Promise((resolve, reject) => {
      const timer = this.timers.setTimeout(() => reject(new Error('timed out')), ms);
      Promise.resolve(promise).then(
        (v) => {
          this.timers.clearTimeout(timer);
          resolve(v);
        },
        (e) => {
          this.timers.clearTimeout(timer);
          reject(e);
        },
      );
    });
  }

  /** One read of /data at a time (a slow one is waited for by the next try). */
  readStore() {
    if (!this.loading) {
      this.loading = Promise.resolve()
        .then(() => this.store.load())
        .finally(() => {
          this.loading = undefined;
        });
    }
    return this.loading;
  }

  async loadMemory() {
    if (this.memoryState !== 'unloaded') return;
    try {
      const raw = await this.bounded(this.readStore(), TIMINGS.dataWait);
      this.memory = normalizeMemory(raw, this.now());
      this.memoryState = 'loaded';
    } catch (err) {
      // Unreadable is not empty: nothing is written over it; read again every
      // 10 s (one read at a time), the start goes on meanwhile.
      this.memoryState = 'unreadable';
      this.logger.warn(`Meraki: /data unreadable (${err?.message ?? 'error'}): read again in 10 s`);
      this.armMemoryRetry();
    }
    this.memoryTimes();
  }

  /** The pause and the last read kept in /data, applied to the clocks of this run. */
  memoryTimes() {
    const now = this.now();
    const mono = this.mono();
    const left = (this.memory.pausedUntil ?? 0) - now;
    if (left > 0) {
      this.pauseEnd = Math.max(this.pauseEnd, mono + Math.min(left, TIMINGS.rateLimitMax));
    }
    // Written at most once a minute: it may have been up to a minute later than kept.
    if (this.memory.lastReadAt !== null) {
      const ago = Math.max(0, now - this.memory.lastReadAt - TIMINGS.attemptWriteEvery);
      this.lastReadMono = Math.max(this.lastReadMono, mono - ago);
    }
  }

  armMemoryRetry() {
    if (this.memoryTimer !== undefined || this.closed) return;
    this.memoryTimer = this.later(TIMINGS.dataRetry, async () => {
      this.memoryTimer = undefined;
      if (this.memoryState !== 'unreadable' || this.closed) return;
      let raw;
      try {
        raw = await this.bounded(this.readStore(), TIMINGS.dataWait);
      } catch {
        this.armMemoryRetry();
        return;
      }
      if (this.memoryState !== 'unreadable' || this.closed) return;
      this.adoptLateMemory(raw);
    });
  }

  /** /data read at last: what this run decided meanwhile wins. */
  adoptLateMemory(raw) {
    const late = normalizeMemory(raw, this.now());
    const mine = this.memory;
    if (mine.refused) late.refused = mine.refused;
    late.pausedUntil = Math.max(late.pausedUntil ?? 0, mine.pausedUntil ?? 0) || null;
    late.lastReadAt = Math.max(late.lastReadAt ?? 0, mine.lastReadAt ?? 0) || null;
    this.memory = late;
    this.memoryState = 'loaded';
    this.memoryTimes();
    this.logger.info('Meraki: /data read');
    // A refusal kept for this very key (never one this run already passed).
    if (!this.online && !this.blocked && this.refusalKept()) {
      this.blocked = true;
      this.refusedKey = this.config.key;
    }
    this.saveSoon().catch(() => {});
    this.background(this.showStatus());
  }

  /** Writes /data in the background. */
  saveSoon() {
    if (this.memoryState !== 'loaded') return Promise.reject(new Error('/data unreadable'));
    const write = Promise.resolve(this.store.save(this.memory));
    write.catch((err) => this.logger.warn(`Meraki: writing /data failed (${err?.message})`));
    return write;
  }

  // --- Lifecycle -----------------------------------------------------------------

  /**
   * Connected to Gladys (the first time and after every reconnection): the
   * configuration is read; when that fails, it is tried again, spaced (5 s,
   * 15 s, 30 s, then every minute), without end, the status saying so.
   */
  async connectedWith(getConfig) {
    const seq = ++this.connectSeq;
    this.timers.clearTimeout(this.configTimer);
    this.configTimer = undefined;
    let raw;
    try {
      raw = await getConfig();
    } catch (err) {
      if (seq !== this.connectSeq || this.closed) return;
      const wait =
        TIMINGS.configRetry[Math.min(this.configFailures, TIMINGS.configRetry.length - 1)];
      this.configFailures += 1;
      this.logger.warn(
        `Meraki: reading the configuration failed (${err?.message ?? 'error'}); next try in ${Math.round(wait / 1000)} s`,
      );
      this.lastStatus = undefined;
      await this.setStatus(false, T.configUnread(Math.round(wait / 1000)));
      if (seq !== this.connectSeq || this.closed) return;
      this.configTimer = this.later(wait, () => {
        this.configTimer = undefined;
        this.connectedWith(getConfig).catch(() => this.logger.error('Meraki: start failed'));
      });
      return;
    }
    if (seq !== this.connectSeq || this.closed) return;
    this.configFailures = 0;
    if (!this.started) {
      this.started = true;
      await this.start(raw);
      return;
    }
    await this.applyConfig(raw);
  }

  async configUpdated(raw = {}) {
    if (!this.started) {
      this.started = true;
      await this.start(raw);
      return;
    }
    await this.applyConfig(raw);
  }

  /** The same configuration keeps the session; options only keep it too; another one starts again. */
  async applyConfig(raw) {
    const next = normalizeConfig(raw);
    if (sameConfig(next, this.config)) {
      this.raw = { ...(raw ?? {}) };
      // Gladys may have restarted: what it keeps in memory only is sent again
      // (status, Discovery, badges), never an old value as a new one.
      this.lastStatus = undefined;
      this.discoveredKey = undefined;
      this.transports.clear();
      this.published.clear();
      this.refreshCreated();
      await this.publishDiscovery();
      await this.showStatus();
      await this.publishTransports();
      return;
    }
    if (sameSession(next, this.config)) {
      // Options only (networks, tracked addresses, delays, language): the
      // session goes on; the next read is at its time.
      const networksChanged =
        JSON.stringify(next.networks) !== JSON.stringify(this.config.networks);
      this.raw = { ...(raw ?? {}) };
      this.config = next;
      this.discoveredKey = undefined;
      for (const mac of this.lastSeen.keys()) {
        if (!next.macs.includes(mac)) this.lastSeen.delete(mac);
      }
      if (networksChanged) {
        // Other networks: what was read of the old ones says nothing of the new ones.
        this.read = {
          ...this.read,
          chosen: [],
          selection: { complete: false },
          clients: new Map(),
        };
        this.lastSeen.clear();
        this.firstClientsAt = undefined;
      }
      await this.publishDiscovery();
      if (this.online && !this.reading) {
        const interval = this.readInterval();
        this.scheduleRead(
          this.generation,
          clamp(this.lastReadMono + interval - this.mono(), 0, interval),
        );
      }
      await this.showStatus();
      return;
    }
    this.logger.info('Meraki: configuration changed, starting again');
    await this.start(raw);
  }

  /**
   * A new session. The first read is `tick`'s to time: never sooner than the
   * interval after the last read (this run, or /data after a restart), nor
   * during a pause; another key, region or organization reads at once.
   */
  async start(raw = {}) {
    this.stop();
    const generation = this.generation;
    this.raw = { ...(raw ?? {}) };
    const previous = this.config;
    this.config = normalizeConfig(raw);
    await this.loadMemory();
    if (!this.current(generation)) return;
    const c = this.config;
    const before = previous.key !== '';
    const keyChanged = before && (previous.key !== c.key || previous.region !== c.region);
    const sessionChanged = keyChanged || (before && previous.organizationId !== c.organizationId);
    if (sessionChanged) this.lastReadMono = -Infinity;
    // Another key saved while running: the refusal kept was the old one's.
    if (keyChanged && this.memory.refused) {
      this.memory.refused = null;
      this.saveSoon().catch(() => {});
    }
    if (sessionChanged) {
      this.read = emptyRead();
      this.lastSeen.clear();
      this.firstClientsAt = undefined;
      this.clientNames.clear();
    }
    this.abort = new AbortController();
    this.online = false;
    this.lastError = undefined;
    this.failures = 0;
    this.lastStatus = undefined;
    this.discoveredKey = undefined;
    this.transports.clear();
    this.refreshCreated();
    // In this process, the refused key itself decides (another one is always
    // tried); after a restart, the two marks of /data.
    if (this.refusedKey !== undefined) this.blocked = !c.error && c.key === this.refusedKey;
    else this.blocked = this.refusalKept();
    if (this.blocked) this.refusedKey = c.key;
    if (c.error) {
      await this.showStatus();
      return;
    }
    await this.publishDiscovery();
    await this.showStatus();
    if (!this.current(generation)) return;
    this.scheduleRead(generation, 0);
  }

  /** The reads and the timers of this run end. */
  stop({ shutdown = false } = {}) {
    this.generation += 1;
    this.timers.clearTimeout(this.readTimer);
    this.readTimer = undefined;
    this.abort.abort();
    for (const gate of this.gates) {
      this.timers.clearTimeout(gate.timer);
      gate.resolve();
    }
    this.gates.clear();
    this.online = false;
    this.reading = false;
    if (shutdown) {
      this.closed = true;
      this.timers.clearTimeout(this.configTimer);
      this.timers.clearTimeout(this.memoryTimer);
      this.memoryTimer = undefined;
      this.configTimer = undefined;
    }
  }

  /** The container stops: reads end, /data keeps the last state. */
  async shutdown() {
    this.stop({ shutdown: true });
    if (this.memoryState === 'loaded') {
      await this.bounded(this.store.save(this.memory), TIMINGS.dataWait).catch(() => {});
    }
  }

  current(generation) {
    return generation === this.generation && !this.closed;
  }

  pauseLeft() {
    return Math.max(0, this.pauseEnd - this.mono());
  }

  paused() {
    return this.pauseLeft() > 0;
  }

  // --- Key, refusal ----------------------------------------------------------------

  refusalKept() {
    const r = this.memory.refused;
    const c = this.config;
    if (!r || r.region !== c.region || c.error) return false;
    const marks = keyMarks(r.salt, c.region, c.key);
    return marks.a === r.a && marks.b === r.b;
  }

  /** The key was refused (HTTP 401 on GET /organizations): kept, never tried alone. */
  refuseKey(key, region) {
    const c = this.config;
    if (key !== c.key || region !== c.region) return;
    this.refusedKey = c.key;
    if (this.blocked) return;
    this.blocked = true;
    this.logger.warn('Meraki: the API key was refused; waiting for another one or the Test button');
    if (this.memoryState !== 'loaded') return;
    const salt = newSalt();
    this.memory.refused = { region: c.region, salt, ...keyMarks(salt, c.region, c.key) };
    this.saveSoon().catch(() => {});
  }

  /** The key taken: a refusal kept is erased. */
  clearRefusal() {
    this.blocked = false;
    this.refusedKey = undefined;
    if (this.memory.refused) {
      this.memory.refused = null;
      this.saveSoon().catch(() => {});
    }
  }

  /** Spaces the requests: one at a time, `TIMINGS.spacing` apart at least. */
  async gate() {
    const wait = this.lastRequestMono + TIMINGS.spacing - this.mono();
    if (wait > 0) {
      await new Promise((resolve) => {
        const gate = { resolve };
        gate.timer = this.later(wait, () => {
          this.gates.delete(gate);
          resolve();
        });
        this.gates.add(gate);
      });
    }
    this.lastRequestMono = this.mono();
  }

  /** A client of the Dashboard: its key and base are those of the configuration when built. */
  newClient(signal, c = this.config) {
    return {
      key: c.key,
      region: c.region,
      api: createMeraki({
        base: this.baseOverride ?? c.base,
        key: c.key,
        signal,
        gate: () => this.gate(),
        fetch: this.fetch,
        timeouts: this.timeouts,
      }),
    };
  }

  // --- Reading -------------------------------------------------------------------

  readInterval() {
    return this.config.pollInterval * 1000;
  }

  scheduleRead(generation, ms) {
    this.timers.clearTimeout(this.readTimer);
    this.readTimer = this.later(ms, () => {
      this.readTimer = undefined;
      if (this.current(generation)) {
        this.tick(generation).catch((err) => this.logger.error(`Meraki loop: ${err?.message}`));
      }
    });
  }

  /** Records the time of a read before it leaves (in /data at most once a minute). */
  noteAttempt() {
    const now = this.mono();
    this.lastReadMono = now;
    if (this.memoryState !== 'loaded') return;
    if (now - this.lastAttemptSaved < TIMINGS.attemptWriteEvery) return;
    this.lastAttemptSaved = now;
    this.memory.lastReadAt = this.now();
    this.saveSoon().catch(() => {});
  }

  /**
   * One read of the loop (or of the Test button, `test`: a refused key is
   * tried once). Resolves { ok } or { err } or why nothing was sent.
   */
  async tick(generation, { test = false } = {}) {
    if (!this.current(generation) || this.reading) return { busy: true };
    if (this.config.error || (this.blocked && !test)) {
      this.online = false;
      await this.showStatus();
      await this.publishTransports();
      return { blocked: true };
    }
    if (this.paused()) {
      await this.showStatus();
      this.scheduleRead(generation, this.pauseLeft());
      return { paused: true };
    }
    // Never sooner than the interval after the last read, whoever made it.
    const early = this.lastReadMono + this.readInterval() - this.mono();
    if (early > 0 && !test) {
      this.scheduleRead(generation, early);
      return { early: true };
    }
    this.timers.clearTimeout(this.readTimer);
    this.readTimer = undefined;
    this.reading = true;
    const client = this.newClient(this.abort.signal);
    this.noteAttempt();
    let read;
    try {
      read = await this.readCycle(client, generation);
    } catch (err) {
      if (this.current(generation)) await this.fail(generation, err, client);
      return { err };
    } finally {
      if (this.current(generation)) this.reading = false;
    }
    if (!this.current(generation)) return { err: new MerakiError('aborted', 'stopped') };
    // The key taken: a refusal kept (this key, or one before it) is erased.
    if (this.blocked || this.memory.refused || this.refusedKey !== undefined) this.clearRefusal();
    await this.takeRead(read);
    const delay = this.paused()
      ? Math.max(this.pauseLeft(), this.readInterval())
      : this.readInterval();
    this.scheduleRead(generation, delay);
    return { ok: true, read };
  }

  /** The organization of the configuration among those the key sees. */
  chooseOrganization(orgs) {
    const id = this.config.organizationId;
    if (id !== undefined) {
      const org = orgs.find((o) => o.id === id);
      if (!org) throw new MerakiError('org-missing', 'organization not found');
      return org;
    }
    if (orgs.length === 0) throw new MerakiError('org-none', 'no organization');
    if (orgs.length > 1) throw new MerakiError('org-choose', 'several organizations', { orgs });
    return orgs[0];
  }

  /**
   * The networks whose clients are read: the ones typed (id, or name without
   * case), else every network with access points. `complete` is false when
   * a typed one is not found, when there are more than 10, or when the list
   * of networks itself is incomplete.
   */
  chooseNetworks(networks, listComplete) {
    const typed = this.config.networks;
    if (typed.length > 0) {
      const chosen = [];
      const missing = [];
      for (const [i, entry] of typed.entries()) {
        const lower = entry.toLowerCase();
        const net =
          networks.find((n) => n.id === entry) ??
          networks.find((n) => n.name.toLowerCase() === lower);
        if (!net) missing.push(i + 1);
        else if (!chosen.includes(net)) chosen.push(net);
      }
      return { chosen, selection: { complete: missing.length === 0, missing } };
    }
    const wireless = networks.filter((n) => n.productTypes.includes(PRODUCT_TYPES.AP));
    if (wireless.length > LIMITS.clientNetworks) {
      return {
        chosen: wireless.slice(0, LIMITS.clientNetworks),
        selection: { complete: false, tooMany: wireless.length },
      };
    }
    return { chosen: wireless, selection: { complete: listComplete } };
  }

  /** The secondary reads: a failure is kept, never thrown, but a pause or a stop ends the cycle. */
  async secondary(generation, what, fn) {
    try {
      return { value: await fn() };
    } catch (err) {
      if (!this.current(generation)) throw new MerakiError('aborted', 'stopped');
      if (err?.kind === 'aborted') throw err;
      if (pausing(err)) this.pause(err);
      this.logger.debug?.(`Meraki: ${what} not read (${err?.message})`);
      return { error: err };
    }
  }

  /** The organizations, then networks, devices and clients (each secondary). */
  async readCycle(client, generation) {
    const { api } = client;
    let orgItems;
    try {
      orgItems = await api.list(
        '/organizations',
        { perPage: LIMITS.perPage.organizations },
        { maxItems: LIMITS.organizations },
      );
    } catch (err) {
      // The only refusal: a 401 on the route that needs nothing but the key.
      if (err?.kind === 'unauth') throw new MerakiError('denied', 'API key refused');
      throw err;
    }
    if (!this.current(generation)) throw new MerakiError('aborted', 'stopped');
    const read = emptyRead();
    read.orgs = organizationsOf(orgItems.items);
    const org = this.chooseOrganization(read.orgs);
    if (!org.apiEnabled) throw new MerakiError('api-disabled', 'API disabled for the organization');
    read.org = org;

    const nets = await this.secondary(generation, 'networks', () =>
      api.list(
        `/organizations/${org.id}/networks`,
        { perPage: LIMITS.perPage.networks },
        { maxItems: LIMITS.networks },
      ),
    );
    if (nets.error) read.networksError = nets.error;
    else read.networks = { list: networksOf(nets.value.items), complete: nets.value.complete };
    if (ends(nets.error)) return read;

    const avail = await this.secondary(generation, 'devices', () =>
      api.list(
        `/organizations/${org.id}/devices/availabilities`,
        {
          perPage: LIMITS.perPage.availabilities,
          productTypes: [PRODUCT_TYPES.AP, PRODUCT_TYPES.SWITCH],
        },
        { maxItems: LIMITS.devices },
      ),
    );
    if (avail.error) read.devicesError = avail.error;
    else read.devices = { ...devicesOf(avail.value.items), complete: avail.value.complete };
    if (ends(avail.error)) return read;

    if (!read.networks) {
      read.selection = { complete: false };
      return read;
    }
    const { chosen, selection } = this.chooseNetworks(read.networks.list, read.networks.complete);
    read.chosen = chosen;
    read.selection = selection;
    for (const net of chosen) {
      const got = await this.secondary(generation, 'clients', () =>
        api.list(
          `/networks/${net.id}/clients`,
          {
            timespan: CLIENTS_TIMESPAN,
            perPage: LIMITS.perPage.clients,
            statuses: ['Online'],
          },
          { maxItems: LIMITS.clientsPerNetwork },
        ),
      );
      if (got.error) {
        read.clientsError = got.error;
        if (ends(got.error)) return read;
        continue;
      }
      const list = clientsOf(got.value.items);
      read.clients.set(net.id, {
        online: list.online,
        complete: got.value.complete && list.unreadable === 0,
      });
    }
    return read;
  }

  retryDelay(err) {
    if (pausing(err)) {
      return clamp(
        err.retryAfter ?? TIMINGS.rateLimitMin,
        TIMINGS.rateLimitMin,
        TIMINGS.rateLimitMax,
      );
    }
    const backoff = Math.min(
      TIMINGS.retryMax,
      TIMINGS.retryMin * 2 ** Math.max(0, this.failures - 1),
    );
    return Math.max(backoff, this.readInterval());
  }

  /** A 429 or a 5xx: every read waits (bounded, kept in /data). */
  pause(err) {
    const delay = this.retryDelay(err);
    this.pauseEnd = Math.max(this.pauseEnd, this.mono() + delay);
    this.memory.pausedUntil = Math.max(this.memory.pausedUntil ?? 0, this.now() + delay);
    this.saveSoon().catch(() => {});
    return delay;
  }

  async fail(generation, err, client) {
    this.online = false;
    this.lastError = err;
    if (err?.kind === 'denied') {
      this.refuseKey(client.key, client.region);
      if (this.blocked) {
        await this.showStatus();
        await this.publishTransports();
        return;
      }
    }
    this.failures += 1;
    const delay = pausing(err) ? this.pause(err) : this.retryDelay(err);
    if (err instanceof MerakiError) {
      this.logger.warn(`Meraki: ${err.message} (next read in ${Math.round(delay / 1000)} s)`);
    } else {
      this.logger.error('Meraki: unexpected failure', err);
    }
    await this.showStatus();
    await this.publishTransports();
    if (this.current(generation)) this.scheduleRead(generation, delay);
  }

  /** The client lists of this read, merged: { online, complete } or undefined when none was read. */
  clientLists(read = this.read) {
    if (!read.networks || read.chosen.length === 0) {
      return read.networks && read.selection.complete
        ? { online: new Map(), complete: true, total: 0 }
        : undefined;
    }
    const online = new Map();
    let complete = read.selection.complete;
    let total = 0;
    let any = false;
    for (const net of read.chosen) {
      const list = read.clients.get(net.id);
      if (!list) {
        complete = false;
        continue;
      }
      any = true;
      if (!list.complete) complete = false;
      for (const [mac, name] of list.online) {
        if (!online.has(mac)) total += 1;
        online.set(mac, name);
      }
    }
    return any ? { online, complete, total } : undefined;
  }

  /** A read done: online, presence times, Discovery, states, status. */
  async takeRead(read) {
    const wasOnline = this.online;
    const now = this.mono();
    this.read = read;
    this.readAt = now;
    this.online = true;
    this.failures = 0;
    this.lastError = undefined;
    const lists = this.clientLists(read);
    if (lists) {
      // The away delay of a never-seen address counts from the first COMPLETE lists.
      if (this.firstClientsAt === undefined && lists.complete) this.firstClientsAt = now;
      for (const mac of this.config.macs) {
        if (!lists.online.has(mac)) continue;
        this.lastSeen.set(mac, now);
        const name = lists.online.get(mac);
        if (name) this.clientNames.set(mac, name);
      }
    }
    if (!wasOnline) this.logger.info('Meraki: connected');
    await this.publishDiscovery();
    await this.publishStates();
    await this.showStatus();
    await this.publishTransports();
  }

  // --- Discovery, states, badges, status ------------------------------------------

  /** The access points and switches published as devices (the first 128). */
  deviceObjects() {
    return (this.read.devices?.devices ?? [])
      .filter((d) => d.productType === PRODUCT_TYPES.AP || d.productType === PRODUCT_TYPES.SWITCH)
      .slice(0, LIMITS.deviceObjects);
  }

  devices() {
    const language = this.config.language;
    const out = [];
    const org = this.read.org;
    if (org)
      out.push(buildDevice(this.gladys, 'org', { id: org.id, name: org.name }, { language }));
    for (const net of this.read.chosen) {
      out.push(buildDevice(this.gladys, 'network', { id: net.id, name: net.name }, { language }));
    }
    for (const d of this.deviceObjects()) {
      const kind = d.productType === PRODUCT_TYPES.AP ? 'ap' : 'switch';
      out.push(
        buildDevice(
          this.gladys,
          'device',
          { id: d.serial, name: d.name, kindLabel: word(T.kind[kind], language) },
          { language, model: word(T.kind[kind], language) },
        ),
      );
    }
    for (const mac of this.config.macs) {
      out.push(
        buildDevice(
          this.gladys,
          'client',
          { id: mac, name: this.clientNames.get(mac) },
          { language },
        ),
      );
    }
    return out;
  }

  async publishDiscovery() {
    if (this.config.error || this.closed || !this.read.org) return;
    const devices = this.devices();
    const key = JSON.stringify(devices);
    if (key === this.discoveredKey) return;
    try {
      await this.gladys.publishDiscoveredDevices(devices);
      this.discoveredKey = key;
    } catch (err) {
      this.logger.warn(`Meraki: publishing the Discovery failed (${err?.message})`);
    }
  }

  /**
   * The presence of a tracked address now: 1 seen in this read, or within the
   * away delay; 0 not seen for longer in complete lists; undefined otherwise.
   */
  presenceOf(mac) {
    const lists = this.clientLists();
    if (!lists) return undefined;
    if (lists.online.has(mac)) return 1;
    if (!lists.complete) return undefined;
    const delay = this.config.awayDelay * 60_000;
    const seen = this.lastSeen.get(mac);
    const now = this.readAt;
    if (seen !== undefined) return now - seen < delay ? 1 : 0;
    // Never seen since the start: away only once a full delay of lists missed it.
    if (this.firstClientsAt === undefined) return undefined;
    return now - this.firstClientsAt >= delay ? 0 : undefined;
  }

  /** Devices online of a product type, or undefined when the list cannot tell. */
  onlineCount(productType) {
    const d = this.read.devices;
    if (!d || !d.complete || d.unnamed > 0) return undefined;
    let n = 0;
    for (const device of d.devices) {
      if (device.productType !== productType) continue;
      const online = onlineOf(device.status);
      if (online === undefined) return undefined;
      n += online;
    }
    return n;
  }

  /** The values of this read for the created features; never a stale value as new. */
  collectStates() {
    const states = [];
    const add = (id, value) => {
      if (value === undefined || !Number.isFinite(value) || !this.created.has(id)) return;
      states.push({ device_feature_external_id: id, state: value });
    };
    const org = this.read.org;
    const lists = this.clientLists();
    if (org) {
      const ids = idsOf(this.gladys, 'org', org.id);
      add(ids.feature(FEATURES.APS_ONLINE), this.onlineCount(PRODUCT_TYPES.AP));
      add(ids.feature(FEATURES.SWITCHES_ONLINE), this.onlineCount(PRODUCT_TYPES.SWITCH));
      add(ids.feature(FEATURES.CLIENTS), lists?.complete ? lists.total : undefined);
    }
    for (const net of this.read.chosen) {
      const list = this.read.clients.get(net.id);
      if (list?.complete) {
        add(
          idsOf(this.gladys, 'network', net.id).feature(FEATURES.NETWORK_CLIENTS),
          list.online.size,
        );
      }
    }
    const d = this.read.devices;
    if (d) {
      const read = new Map(d.devices.map((x) => [x.serial, x]));
      for (const serial of new Set([...read.keys(), ...this.createdIds('device')])) {
        const device = read.get(serial);
        const id = idsOf(this.gladys, 'device', serial).feature(FEATURES.ONLINE);
        if (device) add(id, onlineOf(device.status));
        // Not in a complete list of the organization: offline (removed or moved).
        else if (d.complete && d.unnamed === 0) add(id, 0);
      }
    }
    for (const mac of this.config.macs) {
      add(idsOf(this.gladys, 'client', mac).feature(FEATURES.PRESENCE), this.presenceOf(mac));
    }
    return states;
  }

  /** The ids of the created devices of a kind. */
  createdIds(kind) {
    const out = [];
    for (const device of this.gladys.devices ?? []) {
      const parsed = parseExternalId(this.gladys, device?.external_id);
      if (parsed?.kind === kind && parsed.feature === null) out.push(parsed.id);
    }
    return out;
  }

  /**
   * Only what changed (or an unchanged value older than 30 min), within 240
   * states a minute; what does not fit goes at the next read, in turn.
   */
  async publishStates() {
    if (this.config.error || this.closed) return;
    const now = this.mono();
    const all = this.collectStates().filter((s) => {
      const last = this.published.get(s.device_feature_external_id);
      return !last || last.value !== s.state || now - last.at >= TIMINGS.stateHeartbeat;
    });
    if (all.length === 0) return;
    this.stateWindow = this.stateWindow.filter((t) => now - t < 60_000);
    const room = LIMITS.statesPerMinute - this.stateWindow.length;
    if (room <= 0) return;
    const start = this.stateCursor % all.length;
    const states = [...all.slice(start), ...all.slice(0, start)].slice(0, room);
    this.stateCursor = start + states.length;
    try {
      await this.gladys.publishChangedStates(states, { heartbeat: TIMINGS.stateHeartbeat });
      for (const s of states) {
        this.stateWindow.push(now);
        this.published.set(s.device_feature_external_id, { value: s.state, at: now });
      }
    } catch (err) {
      this.logger.warn(`Meraki: sending the states failed (${err?.message})`);
    }
  }

  /** The badge of each created device: unreachable while the Dashboard is not read. */
  async publishTransports() {
    if (this.config.error || this.closed) return;
    const out = [];
    const d = this.read.devices;
    const serials = new Set((d?.devices ?? []).map((x) => x.serial));
    for (const device of this.gladys.devices ?? []) {
      const parsed = parseExternalId(this.gladys, device?.external_id);
      if (!parsed || parsed.feature !== null) continue;
      let badge = { transport: DEVICE_TRANSPORTS.CLOUD };
      if (!this.online) badge = { transport: DEVICE_TRANSPORTS.UNREACHABLE };
      else if (parsed.kind === 'device' && d?.complete && !serials.has(parsed.id)) {
        badge = { transport: DEVICE_TRANSPORTS.CLOUD, degraded: true, message: T.badge.missing };
      }
      const key = JSON.stringify(badge);
      if (this.transports.get(device.external_id) === key) continue;
      this.transports.set(device.external_id, key);
      out.push({ external_id: device.external_id, ...badge });
    }
    if (out.length === 0) return;
    await this.gladys
      .publishTransports(out)
      .catch((err) => this.logger.warn(`Meraki: badges failed (${err?.message})`));
  }

  async setStatus(connected, message) {
    const key = JSON.stringify([connected, message ?? null]);
    if (key === this.lastStatus) return;
    this.lastStatus = key;
    await this.gladys
      .setConnectionStatus(connected, message)
      .catch((err) => this.logger.warn(`Meraki: setConnectionStatus failed (${err?.message})`));
  }

  /** The status from what is known now (one text, bounded). */
  statusText() {
    const c = this.config;
    const parts = [];
    let connected = false;
    if (c.error) parts.push(T.configError(c.error, c.errorAt));
    else if (this.blocked) parts.push(T.keyRefused);
    else if (this.paused()) parts.push(T.paused(Math.ceil(this.pauseLeft() / 60_000)));
    else if (this.online) {
      connected = true;
      const r = this.read;
      const lists = this.clientLists();
      const macs = c.macs;
      const count = (v) => (v === undefined ? '?' : v);
      parts.push(
        T.connected({
          org: r.org.name,
          aps: count(this.onlineCount(PRODUCT_TYPES.AP)),
          switches: count(this.onlineCount(PRODUCT_TYPES.SWITCH)),
          clients: lists?.complete ? lists.total : '?',
          networks: r.chosen.length,
          tracked: macs.length,
          present: macs.filter((m) => this.presenceOf(m) === 1).length,
          interval: c.pollInterval,
        }),
      );
      if (r.networksError) parts.push(T.unread('networks', r.networksError));
      if (r.devicesError) parts.push(T.unread('devices', r.devicesError));
      if (r.clientsError) parts.push(T.unread('clients', r.clientsError));
      if (r.selection.tooMany) parts.push(T.tooManyNetworks(r.selection.tooMany));
      if (r.selection.missing?.length) parts.push(T.networksMissing(r.selection.missing));
      if (r.networks && r.chosen.length === 0 && c.networks.length === 0) parts.push(T.noNetwork);
      if (lists && !lists.complete && macs.length > 0) parts.push(T.incomplete);
      if (r.devices && (!r.devices.complete || r.devices.unnamed > 0))
        parts.push(T.devicesIncomplete);
    } else if (this.lastError) parts.push(T.failure(this.lastError));
    else parts.push(T.connecting);
    if (this.memoryState === 'unreadable') parts.push(T.dataUnreadable);
    return { connected, message: T.join(parts) };
  }

  async showStatus() {
    if (this.closed) return;
    const { connected, message } = this.statusText();
    await this.setStatus(connected, message);
  }

  /** A promise not awaited: its failure is logged. */
  background(promise) {
    promise?.catch?.((err) => this.logger.warn(`Meraki: ${err?.message}`));
  }

  // --- Devices created by the user -------------------------------------------------

  refreshCreated() {
    this.created = new Set(
      (this.gladys.devices ?? []).flatMap((d) => (d.features ?? []).map((f) => f.external_id)),
    );
  }

  /**
   * A device created (or updated): the SDK forgot its values, so they are sent
   * again, from the last read only if it is recent (never an old value as new).
   */
  async deviceCreated(device) {
    this.refreshCreated();
    for (const f of device?.features ?? []) {
      this.created.add(f.external_id);
      this.published.delete(f.external_id);
    }
    if (device?.external_id) this.transports.delete(device.external_id);
    if (this.online && this.mono() - this.readAt <= this.readInterval()) await this.publishStates();
    await this.publishTransports();
  }

  async deviceDeleted(device) {
    this.refreshCreated();
    if (device?.external_id) this.transports.delete(device.external_id);
  }

  /** The Scan button: the Discovery again; never a read sooner than the interval after the last one. */
  async scan() {
    this.discoveredKey = undefined;
    await this.publishDiscovery();
    if (this.reading || this.mono() - this.lastReadMono < this.readInterval()) return;
    await this.tick(this.generation);
  }

  /** Every feature is read only: nothing is ever sent to the Dashboard. */
  async setValue() {
    throw new Error(word(T.readOnly, this.config.language));
  }

  // --- Button of the configuration screen --------------------------------------------

  async testConnection() {
    await this.loadMemory();
    const now = this.mono();
    if (this.lastTest && now - this.lastTest.at < TIMINGS.testSpacing) return this.lastTest.result;
    const result = await this.runTest();
    this.lastTest = { at: this.mono(), result };
    return result;
  }

  async runTest() {
    const c = this.config;
    if (c.error) return T.configError(c.error, c.errorAt);
    if (this.paused()) {
      const { message } = this.statusText();
      return T.test.paused(message, Math.ceil(this.pauseLeft() / 1000));
    }
    if (this.reading) return T.test.reading;
    const wait = this.lastReadMono + this.readInterval() - this.mono();
    if (wait > 0 && !this.blocked) {
      const { message } = this.statusText();
      return T.test.waiting(message, Math.ceil(wait / 1000));
    }
    const result = await this.tick(this.generation, { test: true });
    if (result.ok) return T.test.ok(result.read.org.name);
    if (result.err?.kind === 'denied') return T.keyRefused;
    if (result.err) return T.failure(result.err);
    return this.statusText().message;
  }
}
