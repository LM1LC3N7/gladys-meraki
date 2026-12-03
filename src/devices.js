// -----------------------------------------------------------------------------
// The Gladys devices of a Meraki organization (pure):
//
//   `ext:<selector>:meraki-org:<organization id>`   access points and switches
//                                                   online, clients online
//   `ext:<selector>:meraki-network:<network id>`    clients online
//   `ext:<selector>:meraki-device:<serial>`         an access point or switch:
//                                                   online
//   `ext:<selector>:meraki-client:<mac>`            a tracked MAC address (12
//                                                   hex digits): present
//
// The ids are fixed (documented): the ids of the Dashboard as given, the
// serial number in small letters, the MAC address in 12 small hex digits.
// Every feature is read only: this integration sends nothing but GET.
//
// A device published again never loses a feature: the features of the device
// created in Gladys (`gladys.devices`) are added back when the blueprint
// lacks them.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as C,
  DEVICE_FEATURE_TYPES as T,
} from '@gladysassistant/integration-sdk';
import { macText } from './config.js';
import { DEVICE_TYPES, FEATURES as F } from './constants.js';
import { featureName, kindName } from './i18n.js';

const reading = (extra) => ({ read_only: true, has_feedback: false, keep_history: true, ...extra });
const binary = () => reading({ category: C.UNKNOWN, type: T.SENSOR.BINARY, min: 0, max: 1 });
// No core category counts devices or clients: `unknown`/`unknown`, no unit.
const count = (max) => reading({ category: C.UNKNOWN, type: T.UNKNOWN.UNKNOWN, min: 0, max });
const presence = () =>
  reading({ category: C.PRESENCE_SENSOR, type: T.SENSOR.BINARY, min: 0, max: 1 });

export const KINDS = {
  org: {
    type: DEVICE_TYPES.ORG,
    id: /^[0-9A-Za-z_-]{1,40}$/,
    features: [
      [F.APS_ONLINE, count(100_000)],
      [F.SWITCHES_ONLINE, count(100_000)],
      [F.CLIENTS, count(1_000_000)],
    ],
  },
  network: {
    type: DEVICE_TYPES.NETWORK,
    id: /^[0-9A-Za-z_-]{1,40}$/,
    features: [[F.NETWORK_CLIENTS, count(100_000)]],
  },
  device: {
    type: DEVICE_TYPES.DEVICE,
    id: /^[a-z0-9-]{4,32}$/,
    features: [[F.ONLINE, binary()]],
  },
  client: {
    type: DEVICE_TYPES.CLIENT,
    id: /^[0-9a-f]{12}$/,
    features: [[F.PRESENCE, presence()]],
  },
};

export const idsOf = (gladys, kind, id) => gladys.externalIds(KINDS[kind].type, id);

/** The features of the created device the blueprint lacks, appended (never fewer). */
export function withCreatedFeatures(device, devices) {
  const created = (devices ?? []).find((d) => d?.external_id === device.external_id);
  if (!created) return device;
  const known = new Set(device.features.map((f) => f.external_id));
  const extra = (created.features ?? []).filter(
    (f) => f && typeof f.external_id === 'string' && !known.has(f.external_id),
  );
  if (extra.length === 0) return device;
  return { ...device, features: [...device.features, ...extra] };
}

const nameOf = (kind, object, language) => {
  if (kind === 'client') {
    const mac = macText(object.id);
    return object.name ? `${object.name} (${mac})` : `${kindName('client', language)} ${mac}`;
  }
  const label = object.kindLabel ?? kindName(kind, language);
  return `${label} ${object.name || object.id}`;
};

/** The device of an organization, network, AP/switch or tracked client: `object` { id, name }. */
export function buildDevice(gladys, kind, object, { language = 'fr', model } = {}) {
  const ids = idsOf(gladys, kind, object.id);
  return withCreatedFeatures(
    {
      name: nameOf(kind, object, language).slice(0, 80),
      external_id: ids.device,
      model: (model ?? kindName(kind, language)).slice(0, 80),
      should_poll: false,
      features: KINDS[kind].features.map(([key, definition]) => ({
        name: featureName(kind, key, language),
        external_id: ids.feature(key),
        ...definition,
      })),
    },
    gladys.devices,
  );
}

/**
 * What a device or feature external id of this integration designates:
 * { kind, id, feature } (feature null for a device), or null.
 */
export function parseExternalId(gladys, externalId) {
  if (typeof externalId !== 'string' || externalId.length > 300) return null;
  for (const [kind, { type, id: idRule, features }] of Object.entries(KINDS)) {
    const prefix = gladys.externalId(`${type}:`);
    if (!externalId.startsWith(prefix)) continue;
    const [id, feature, ...rest] = externalId.slice(prefix.length).split(':');
    if (rest.length > 0 || !idRule.test(id ?? '')) return null;
    if (feature === undefined) return { kind, id, feature: null };
    if (!features.some(([key]) => key === feature)) return null;
    return { kind, id, feature };
  }
  return null;
}
