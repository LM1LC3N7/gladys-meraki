# Third-party notices

This integration is distributed under the Apache License 2.0 (see `LICENSE`).

## Meraki Dashboard API (protocol documentation)

- Read on 2026-12-03: the public documentation of the Meraki Dashboard API v1 of Cisco
  (https://developer.cisco.com/meraki/api-v1/: getting started, rate limit) and its OpenAPI
  specification 1.77.0 (https://github.com/meraki/openapi, `openapi/spec3.json`, published 2026-12-02;
  the repository states no license).
- Used: the base URLs of the regions, the `Authorization: Bearer` header, the routes
  `GET /organizations`, `/organizations/{organizationId}/networks`,
  `/organizations/{organizationId}/devices/availabilities`, `/networks/{networkId}/clients`, their query
  parameters (`perPage`, `productTypes[]`, `timespan`, `statuses[]`) and field names, the `Link` pages,
  the 10 requests per second per organization and the 429 with `Retry-After`, to write the client and the
  simulated Dashboard of the tests.
- No code is copied or ported from Cisco or Meraki (no SDK, no generated client), and none of their
  software is shipped in this image: the integration only calls the API over the network.

## Runtime dependency

- `@gladysassistant/integration-sdk` (Apache-2.0), installed from npm.

Cisco Meraki and its logo are trademarks of Cisco Systems, Inc. This integration is unofficial and is not affiliated with, endorsed or sponsored by Cisco Systems, Inc.
