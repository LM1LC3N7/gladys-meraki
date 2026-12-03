# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human contributors.

## What this is

A Gladys Assistant **external integration**: a Node.js service (Node 22+, ESM, no build step) that runs
in its own sandboxed Docker container and talks to Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js), its only
runtime dependency. It reads a Cisco Meraki organization through the official Dashboard API v1, **read
only**.

## Commands

```bash
npm install
gi test                                   # or npm test (node --test --test-timeout=60000)
node --test test/app.test.js              # one file (through memcap on the dev VM)
npm run lint                              # ESLint
npm run format:check                      # Prettier, as the CI runs it
npm run cover                             # cover.png (800x534), plain Node
memcap node scripts/mutants.mjs "$(mktemp -d)"   # mutants of the guards, one at a time
```

## Architecture

```
index.js                     SDK wiring only (src/handlers.js registers before connect())
src/app.js                   MerakiApp: lifecycle, reads, presence, Discovery, states, status, Test
src/meraki.js                client of the API: four GET routes, key, redirects, pages, bounds, errors
src/model.js                 the answers read into plain objects (pure)
src/devices.js               the Gladys devices (pure)
src/store.js                 /data: refused-key marks, pause, last read
src/config.js                DEFAULT_CONFIG (mirrors the manifest) + normalization, MAC addresses
src/i18n.js                  texts in English and French
test/helpers/fakeMeraki.js   simulated Dashboard on 127.0.0.1
test/kit/                    parts of gladys-testkit (clocks, HTTP server)
scripts/mutants.mjs          mutants of the guards (list and runner)
```

## Safety rules of this integration

- **Read only**: `GET` on the four paths of `ROUTES` only; any other path, a redirect or a next page that
  leaves them is refused before a byte leaves. No feature is writable; `setValue` refuses everything.
  Never add a write route, an action that changes the Dashboard, nor a reboot.
- **Quota**: one request at a time, 250 ms apart at least (`gate()`); a 429 or 5xx pauses every read
  (60 s to 6 h, in /data) and ends the cycle.
- The key goes only in the `Authorization` header, to the base of the region or a host of the same Meraki
  domain over HTTPS. Never logged, in /data, a status nor an error (errors never carry the URL).
- **Refusal**: only a 401 on `GET /organizations`. Two 8-bit salted marks in /data, lifted by the Test
  button or another key; in this process the refused key itself is compared (another key always tried).
- **Presence**: never "away" from an incomplete or unread client list; away only after the away delay;
  unknown is never published as 0.
- Clocks: monotonic for every decision; wall time only for /data.

## Rules

- **External ids are forever**: `meraki-org:<id>`, `meraki-network:<id>`, `meraki-device:<serial>`,
  `meraki-client:<mac 12 hex>`, built with `gladys.externalIds`. The same goes for the manifest keys and
  the feature keys (`src/constants.js` FEATURES).
- **A device published again never loses a feature** (`withCreatedFeatures`).
- **The container rootfs is read-only**: write only under `/data`.
- **Versions belong to the Release workflow**; `test/manifest.test.js` checks that package.json, the lock
  and the manifest agree; never a version written in `src/` or the tests.
- **Changelog**: every user-visible change under `## [Unreleased]`.
- **User-facing text** is bilingual (English and French), docs in sync with the code.
- **Tests never touch the network** beyond 127.0.0.1; every wait is bounded (a test fails, it never
  hangs); test keys are built at run time, never in the format of a real key.
