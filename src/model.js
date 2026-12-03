// -----------------------------------------------------------------------------
// The answers of the Dashboard API read into plain objects (pure, bounded).
// Only the fields used are read; anything else in an entry is ignored. An
// entry that cannot be read is counted, never guessed.
// -----------------------------------------------------------------------------

import { ID, macOf } from './config.js';
import { LIMITS } from './constants.js';

// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

const text = (v, max = LIMITS.nameLength) =>
  typeof v === 'string' ? v.replace(CONTROLS, ' ').trim().slice(0, max) : '';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** GET /organizations: [{ id, name, apiEnabled }] (`apiEnabled` false only when the API says so). */
export function organizationsOf(items) {
  const out = [];
  for (const item of items.slice(0, LIMITS.organizations)) {
    if (!isObject(item) || typeof item.id !== 'string' || !ID.test(item.id)) continue;
    out.push({
      id: item.id,
      name: text(item.name) || item.id,
      apiEnabled: item.api?.enabled !== false,
    });
  }
  return out;
}

/** GET /organizations/{id}/networks: [{ id, name, productTypes }]. */
export function networksOf(items) {
  const out = [];
  for (const item of items.slice(0, LIMITS.networks)) {
    if (!isObject(item) || typeof item.id !== 'string' || !ID.test(item.id)) continue;
    const productTypes = Array.isArray(item.productTypes)
      ? item.productTypes.filter((p) => typeof p === 'string').slice(0, 16)
      : [];
    out.push({ id: item.id, name: text(item.name) || item.id, productTypes });
  }
  return out;
}

/** A serial number of the Dashboard (`Q2XX-XXXX-XXXX`) in small letters, or undefined. */
export const serialOf = (v) =>
  typeof v === 'string' && /^[A-Za-z0-9-]{4,32}$/.test(v) ? v.toLowerCase() : undefined;

const STATUSES = ['online', 'alerting', 'offline', 'dormant'];

/**
 * GET /organizations/{id}/devices/availabilities: { devices: [{ serial, name,
 * productType, status, networkId }], unnamed } where `status` is one of the
 * four of the API, or undefined when unreadable; `unnamed` counts the entries
 * without a readable serial number (counted nowhere else).
 */
export function devicesOf(items) {
  const devices = [];
  let unnamed = 0;
  const seen = new Set();
  for (const item of items.slice(0, LIMITS.devices)) {
    if (!isObject(item)) {
      unnamed += 1;
      continue;
    }
    const serial = serialOf(item.serial);
    if (!serial || seen.has(serial)) {
      unnamed += 1;
      continue;
    }
    seen.add(serial);
    const status = STATUSES.includes(item.status) ? item.status : undefined;
    const networkId =
      typeof item.network?.id === 'string' && ID.test(item.network.id)
        ? item.network.id
        : undefined;
    devices.push({
      serial,
      name: text(item.name),
      productType: typeof item.productType === 'string' ? item.productType : '',
      status,
      networkId,
    });
  }
  return { devices, unnamed };
}

/** online (1), offline (0) or unknown (undefined) from a status of the API. */
export const onlineOf = (status) =>
  status === 'online' || status === 'alerting'
    ? 1
    : status === 'offline' || status === 'dormant'
      ? 0
      : undefined;

/**
 * GET /networks/{id}/clients (asked with `statuses[]=Online`): { online: Map
 * mac -> name, unreadable } where only an entry whose `status` is exactly
 * "Online" counts; an entry without a readable MAC address or status is
 * `unreadable` (the list is then incomplete: it may be a tracked one).
 */
export function clientsOf(items) {
  const online = new Map();
  let unreadable = 0;
  for (const item of items.slice(0, LIMITS.clientsPerNetwork)) {
    const mac = isObject(item) ? macOf(item.mac) : undefined;
    if (!mac) {
      unreadable += 1;
      continue;
    }
    if (item.status === 'Online') online.set(mac, text(item.description));
    else if (item.status !== 'Offline') unreadable += 1;
  }
  return { online, unreadable };
}
