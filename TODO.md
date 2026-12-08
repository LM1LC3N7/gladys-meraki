# TODO — Cisco Meraki v1

Handoff document: what is done, what was decided, what comes next.

## Status

- [x] **Milestone 1 — core** (2026-12-03): client of the Dashboard API v1 (GET on four routes only),
      organization chosen, networks, device availabilities, client lists; Discovery of the organization,
      networks read, access points and switches, tracked MAC addresses; presence with an away delay;
      refused-key marks; 429/5xx pause; docs en/fr. Tested against the SDK's fake Gladys and a simulated
      Dashboard on 127.0.0.1. **Never tested with a real Meraki organization** (no key).

## Decisions

- **Version 0.1.0** set by hand in `package.json`, `package-lock.json`, the manifest and the
  `docker_image` tag (`ghcr.io/lm1lc3n7/gladys-meraki:0.1.0`). The User-Agent reads the version from
  `package.json` (never written in `src/`).
- **Reference**: the public API documentation and the OpenAPI spec 1.77.0 (the `meraki/openapi`
  repository has no license: only read as documentation, nothing copied; the API is called).
- **Read only**: `ROUTES` holds the only four paths, `GET` only; the client refuses any other path before
  sending, and a redirect or a next page that leaves them. Every feature is `read_only`; `setValue`
  refuses. No boolean option in the manifest.
- **Quota**: one request at a time, 250 ms apart at least (4/s, under 10/s per organization: the same key
  may serve other tools). A cycle is 3 requests plus one per network read (more for pages). Refresh
  120 s by default, 60 to 3600 s.
- **Refusal** = HTTP 401 on `GET /organizations` only (the route that needs nothing but the key). A 401/403
  elsewhere, an organization not found, the API disabled: never a refusal. Kept in /data as two 8-bit
  salted marks (labels a and b, region in the input; 1 in 65 536 for another key). In this process the
  refused key itself is compared (memory only), so another key is always tried; after a restart, the
  marks. The Test button tries a refused key once (spaced 10 s).
- **429/5xx**: pause of every read, at least 60 s, the `Retry-After` when longer (seconds, or an HTTP
  date against the answer's `Date`), 6 h at most, kept in /data; the cycle ends at once.
- **Secondary reads**: networks, devices and clients each fail alone; their values stay unknown, the
  status says which one.
- **Redirects**: followed (3 at most) only to the same host, or to a host of the same Meraki domain over
  HTTPS (`n123.meraki.com` for `api.meraki.com`), on an allowed path; the key goes nowhere else. Never
  seen in the spec; kept because the official examples use `curl -L`.
- **Organization**: the one typed (`organization_id`), else the only one the key sees; several: the
  status lists 5 (name and ID) and nothing else is read.
- **Networks read**: the ones typed (ID or exact name without case, 10 at most), else every network with
  `wireless` in its product types when there are 10 at most. More, or a typed one not found, or the list
  of networks cut: presence unknown (the address might be in a network not read).
- **Presence**: `GET /networks/{id}/clients?timespan=3600&statuses[]=Online&perPage=1000`, 5 pages at most;
  present when listed with `status` "Online"; away only after the away delay (5 min by default, 0 to 60)
  without being seen in complete lists; unknown before a full delay after the start, and for incomplete
  or unread lists (an entry without a readable MAC or status makes the list incomplete). Category
  `presence-sensor`/`binary`.
- **Devices online**: `devices/availabilities` with `productTypes[]=wireless&switch`; online or alerting =
  1, offline or dormant = 0; a device missing from a complete list = 0. The counts are unknown when the
  list is cut or an entry is unreadable. 128 devices published at most (the others counted).
- **Ids**: organization and network ids as given (letters, digits, `_`, `-`); serial in small letters; MAC
  in 12 hex digits.
- **Privacy**: only the tracked MAC addresses become devices; the other clients are counted in memory
  only; nothing about clients in /data.
- **Category** `network`; transports `cloud`; world-wide (no `countries`); no `keywords`.
- **CI**: `timeout-minutes` on the jobs of `.github/workflows/ci.yml` (from the neighbour
  gladys-aruba-instant); `Dockerfile` copies `LICENSE` and `THIRD_PARTY_NOTICES.md`, strict `npm ci`.
- **Lock**: `npm audit fix` moved `ws` (dependency of the SDK) to 8.23.1 (GHSA-37g9-w4hg-h9qr, high).
- **Mutants**: 28 guards in `scripts/mutants.mjs`, all killed on 2026-12-03 (one equivalent, noted there).

## Next

- Test with a real organization: the 401 body for a bad key, whether `statuses[]=Online` is honoured,
  how late the client status follows a phone leaving, the shard redirects (if any).
- Maybe: SSID and access point of each tracked client (`recentDeviceSerial`), the uplinks of the
  appliances, per-SSID counts, organization-wide client search (`/organizations/{id}/clients/search`)
  to avoid choosing networks.

## Next patch

- Review r2 minor (`_lots/lot27/reviews/meraki-r2.md`): one isolated Node 22 failure, not reproduced; suspect the "changing the networks" test that steps virtual time by 300 ms under a real 5 s bound: advance the time in one step.
- 2026-12-08 — Logo: none; the Cisco trademark pages (www.cisco.com/c/en/us/about/legal/trademarks.html and /site/us/en/about/legal/trademarks.html, meraki.cisco.com) answer 403, so no permission can be shown; holder read in the footer of https://documentation.meraki.com (© Cisco Systems, Inc.). Notice added.
