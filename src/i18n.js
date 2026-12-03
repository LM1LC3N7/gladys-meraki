// -----------------------------------------------------------------------------
// The texts users read (status, action results, feature names), in English
// and French. A text never quotes the API key nor anything typed by the user
// that was refused (only its position).
// -----------------------------------------------------------------------------

import { FEATURES as F, LIMITS } from './constants.js';

/** The text of a message in a language. */
export const word = (text, language) =>
  typeof text === 'string' ? text : (text?.[language] ?? text?.en ?? '');

const both = (en, fr) => ({ en, fr });
const MAX_STATUS = 900;

const KIND_NAMES = {
  org: both('Meraki organization', 'Organisation Meraki'),
  network: both('Meraki network', 'Réseau Meraki'),
  device: both('Meraki device', 'Équipement Meraki'),
  client: both('Meraki client', 'Client Meraki'),
};

export const kindName = (kind, language = 'fr') =>
  word(KIND_NAMES[kind] ?? both(kind, kind), language);

const NAMES = {
  org: {
    [F.APS_ONLINE]: both('Access points online', "Points d'accès en ligne"),
    [F.SWITCHES_ONLINE]: both('Switches online', 'Commutateurs en ligne'),
    [F.CLIENTS]: both('Clients online (networks read)', 'Clients en ligne (réseaux lus)'),
  },
  network: {
    [F.NETWORK_CLIENTS]: both('Clients online', 'Clients en ligne'),
  },
  device: {
    [F.ONLINE]: both('Online', 'En ligne'),
  },
  client: {
    [F.PRESENCE]: both('Present on the network', 'Présent sur le réseau'),
  },
};

/** The name of a feature. */
export function featureName(kind, key, language = 'fr') {
  const name = NAMES[kind]?.[key];
  return name ? word(name, language) : key;
}

const CONFIG_ERRORS = {
  'no-key': both(
    'Type an API key of the Meraki Dashboard (Organization > API & Webhooks), then save.',
    "Saisissez une clé d'API du Dashboard Meraki (Organisation > API & Webhooks), puis enregistrez.",
  ),
  'bad-key': both(
    `The API key is not valid (letters, digits, _ and - only, ${LIMITS.keyLength.min} to ${LIMITS.keyLength.max} characters).`,
    `La clé d'API n'est pas valide (lettres, nombres, _ et - seulement, de ${LIMITS.keyLength.min} à ${LIMITS.keyLength.max} caractères).`,
  ),
  'bad-organization': both(
    'The organization ID is not valid: type the ID of the Dashboard (a number), not its name.',
    "L'ID d'organisation n'est pas valide : saisissez l'ID du Dashboard (un nombre), pas son nom.",
  ),
  'too-many-networks': both(
    `Too many networks typed (${LIMITS.clientNetworks} at most).`,
    `Trop de réseaux saisis (${LIMITS.clientNetworks} au plus).`,
  ),
  'too-many-macs': both(
    `Too many MAC addresses to track (${LIMITS.trackedMacs} at most).`,
    `Trop d'adresses MAC à suivre (${LIMITS.trackedMacs} au plus).`,
  ),
  invalid: both('The configuration is not valid.', "La configuration n'est pas valide."),
};

const FAILURES = {
  denied: both('API key refused (HTTP 401)', "clé d'API refusée (HTTP 401)"),
  unauth: both('not taken (HTTP 401)', 'non pris (HTTP 401)'),
  forbidden: both('not allowed for this key (HTTP 403)', 'non autorisé pour cette clé (HTTP 403)'),
  notfound: both('not found (HTTP 404)', 'introuvable (HTTP 404)'),
  rate: both('too many requests, paused', 'trop de requêtes, pause'),
  server: both('error of the Dashboard', 'erreur du Dashboard'),
  http: both('unexpected answer', 'réponse inattendue'),
  redirect: both('redirected outside the Meraki API', "redirigé hors de l'API Meraki"),
  network: both('Dashboard unreachable', 'Dashboard injoignable'),
  timeout: both('no answer in time', 'pas de réponse à temps'),
  size: both('answer too large', 'réponse trop grande'),
  format: both('answer not understood', 'réponse non comprise'),
  route: both('route refused', 'route refusée'),
  'org-none': both('this key sees no organization', 'cette clé ne voit aucune organisation'),
  'org-missing': both(
    'the organization ID typed is not among those this key sees',
    "l'ID d'organisation saisi n'est pas parmi celles que voit cette clé",
  ),
  'api-disabled': both(
    'the API is disabled for this organization (Organization > Settings in the Dashboard)',
    "l'API est désactivée pour cette organisation (Organisation > Réglages dans le Dashboard)",
  ),
  aborted: both('stopped', 'arrêté'),
};

const failureWord = (err) => FAILURES[err?.kind] ?? both('error', 'erreur');

const WHAT = {
  networks: both('The list of networks', 'La liste des réseaux'),
  devices: both(
    'The list of access points and switches',
    "La liste des points d'accès et commutateurs",
  ),
  clients: both('A client list', 'Une liste de clients'),
};

export const T = {
  join(parts) {
    const out = {};
    for (const lang of ['en', 'fr']) {
      out[lang] = parts
        .map((p) => word(p, lang))
        .filter(Boolean)
        .join(' ')
        .slice(0, MAX_STATUS);
    }
    return out;
  },
  kind: {
    ap: both('Access point', "Point d'accès"),
    switch: both('Switch', 'Commutateur'),
  },
  configUnread: (s) =>
    both(
      `Gladys did not give the configuration: tried again in ${s} s.`,
      `Gladys n'a pas donné la configuration : nouvel essai dans ${s} s.`,
    ),
  configError: (code, at) => {
    if (code === 'bad-mac') {
      return both(
        `Entry ${at ?? '?'} of the MAC addresses to track is not a MAC address of a device (6 bytes, not broadcast nor multicast).`,
        `L'entrée ${at ?? '?'} des adresses MAC à suivre n'est pas l'adresse MAC d'un appareil (6 octets, ni diffusion ni multicast).`,
      );
    }
    if (code === 'bad-network') {
      return both(
        `Entry ${at ?? '?'} of the networks is not valid (control character, or longer than 128 characters).`,
        `L'entrée ${at ?? '?'} des réseaux n'est pas valide (caractère de contrôle, ou plus de 128 caractères).`,
      );
    }
    return CONFIG_ERRORS[code] ?? CONFIG_ERRORS.invalid;
  },
  keyRefused: both(
    'The Dashboard refused the API key (HTTP 401): nothing is tried again until you save another key or click Test.',
    "Le Dashboard a refusé la clé d'API (HTTP 401) : rien n'est réessayé avant que vous en enregistriez une autre ou cliquiez sur Tester.",
  ),
  paused: (min) =>
    both(
      `The Dashboard asked to wait (429 or 5xx): reads paused for about ${min} min.`,
      `Le Dashboard a demandé d'attendre (429 ou 5xx) : lectures en pause pour environ ${min} min.`,
    ),
  connecting: both('Connecting to the Meraki Dashboard...', 'Connexion au Dashboard Meraki...'),
  connected: ({ org, aps, switches, clients, networks, tracked, present, interval }) =>
    both(
      `Connected to ${org}: ${aps} access point(s) and ${switches} switch(es) online, ${clients} client(s) online in ${networks} network(s) read; ${present}/${tracked} tracked address(es) present; read every ${interval} s.`,
      `Connecté à ${org} : ${aps} point(s) d'accès et ${switches} commutateur(s) en ligne, ${clients} client(s) en ligne dans ${networks} réseau(x) lu(s) ; ${present}/${tracked} adresse(s) suivie(s) présente(s) ; lecture toutes les ${interval} s.`,
    ),
  unread: (what, err) => {
    const why = failureWord(err);
    return both(
      `${WHAT[what].en} was not read (${why.en}): unknown this time.`,
      `${WHAT[what].fr} n'a pas été lue (${why.fr}) : inconnu cette fois.`,
    );
  },
  incomplete: both(
    'The client lists are incomplete (a network not read, more pages, an entry not readable): a tracked address not seen stays unknown (not away).',
    'Les listes de clients sont incomplètes (un réseau non lu, plus de pages, une entrée illisible) : une adresse suivie non vue reste inconnue (pas absente).',
  ),
  devicesIncomplete: both(
    'The list of access points and switches is incomplete: their counts stay unknown.',
    "La liste des points d'accès et commutateurs est incomplète : leurs comptes restent inconnus.",
  ),
  tooManyNetworks: (n) =>
    both(
      `${n} networks with access points: only ${LIMITS.clientNetworks} are read; type the networks to read in the configuration (presence unknown meanwhile).`,
      `${n} réseaux avec des points d'accès : seuls ${LIMITS.clientNetworks} sont lus ; saisissez les réseaux à lire dans la configuration (présence inconnue en attendant).`,
    ),
  networksMissing: (at) =>
    both(
      `Network entry ${at.join(', ')} not found in the organization (presence unknown meanwhile).`,
      `Entrée de réseau ${at.join(', ')} introuvable dans l'organisation (présence inconnue en attendant).`,
    ),
  noNetwork: both(
    'No network of the organization has access points: no client list read.',
    "Aucun réseau de l'organisation n'a de point d'accès : aucune liste de clients lue.",
  ),
  failure: (err) => {
    if (err?.kind === 'org-choose') {
      const list = (err.orgs ?? [])
        .slice(0, 5)
        .map((o) => `${o.name} (${o.id})`)
        .join(', ');
      const more = (err.orgs?.length ?? 0) > 5 ? ', …' : '';
      return both(
        `This key sees several organizations: type the ID of the one to read in the configuration: ${list}${more}.`,
        `Cette clé voit plusieurs organisations : saisissez l'ID de celle à lire dans la configuration : ${list}${more}.`,
      );
    }
    const what = failureWord(err);
    return both(`Meraki: ${what.en}.`, `Meraki : ${what.fr}.`);
  },
  dataUnreadable: both(
    '/data is unreadable: read again every 10 s; meanwhile nothing is kept (refused key, pause).',
    "/data est illisible : relu toutes les 10 s ; en attendant, rien n'est gardé (clé refusée, pause).",
  ),
  readOnly: both(
    'This integration is read only: nothing is sent to the Meraki Dashboard.',
    "Cette intégration est en lecture seule : rien n'est envoyé au Dashboard Meraki.",
  ),
  badge: {
    missing: both(
      'Not in the last read of the organization',
      "Absent de la dernière lecture de l'organisation",
    ),
  },
  test: {
    ok: (org) =>
      both(
        `Connected: the Dashboard answered for ${org}.`,
        `Connecté : le Dashboard a répondu pour ${org}.`,
      ),
    paused: (status, s) =>
      both(`${word(status, 'en')} (${s} s left)`, `${word(status, 'fr')} (encore ${s} s)`),
    waiting: (status, s) =>
      both(
        `${word(status, 'en')} Last read less than the refresh ago: the next one in ${s} s.`,
        `${word(status, 'fr')} Dernière lecture il y a moins que le rafraîchissement : la prochaine dans ${s} s.`,
      ),
    reading: both(
      'A read is running: try again in a few seconds.',
      'Une lecture est en cours : réessayez dans quelques secondes.',
    ),
  },
};
