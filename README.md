# gladys-meraki

[Gladys Assistant](https://gladysassistant.com) external integration for **Cisco Meraki**: the access
points and switches online, the clients online in your networks, and the presence of the MAC addresses
you choose, read through the official Dashboard API v1 (cloud, HTTPS) with an API key. **Read only**:
only `GET` requests on four routes are ever sent.

Unofficial, not affiliated with Cisco nor Meraki. **Never tested with a real device yet.**

- User guide: [English](docs/en.md), [français](docs/fr.md).
- API: Meraki Dashboard API v1 (`https://developer.cisco.com/meraki/api-v1/`, OpenAPI spec 1.77.0):
  `GET /organizations`, `/organizations/{id}/networks`, `/organizations/{id}/devices/availabilities`,
  `/networks/{id}/clients`.
- Safety: one request at a time, 250 ms apart at least (under the 10 per second per organization of the
  API); a 429 or 5xx pauses every read; a refused key is never tried again alone; no feature writes.

## Development

```bash
npm install
gi test    # or: npm test (node --test --test-timeout=60000)
gi ci      # format, lint, tests on Node 24 and 22, Docker build, store validator
```

The tests run against the SDK's fake Gladys and a simulated Dashboard on 127.0.0.1 (the four routes,
Bearer key, `Link` pages, failures on demand), never the network. See `CLAUDE.md` for the architecture and
the rules, `TODO.md` for the decisions and what comes next.

## License

Apache-2.0 (`LICENSE`). Written from the public documentation of the Dashboard API; no code of Cisco or
Meraki is here. See `THIRD_PARTY_NOTICES.md`.

Cisco Meraki and its logo are trademarks of Cisco Systems, Inc.
