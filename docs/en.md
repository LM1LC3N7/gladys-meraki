# Cisco Meraki

Reads your Meraki organization through the official **Dashboard API v1** (cloud, HTTPS) with an API
key, **read only**: the access points and switches online, the clients online in your networks, and
the presence of the MAC addresses you choose (a phone at home, for example).

Never tested with a real device: written from the official API documentation (OpenAPI spec 1.77.0)
and tested against a simulated Dashboard. Unofficial integration, not affiliated with Cisco nor
Meraki.

## Before you start

1. In the Meraki Dashboard, **Organization > Settings**: enable the API access.
2. In your profile (**My profile > API access**), generate an API key. A read-only administrator of
   the organization is enough: the integration never changes anything.
3. In Gladys, paste the key, choose the region of your Dashboard (global for most organizations),
   save.

If the key sees several organizations, the status lists them: copy the ID of the one to read into
"Organization ID".

## What you get

| Device                                     | Features                                                                     |
| ------------------------------------------ | ---------------------------------------------------------------------------- |
| The organization                           | access points online, switches online, clients online (in the networks read) |
| Each network read                          | clients online                                                               |
| Each access point and switch (128 at most) | online (online or alerting = 1; offline or dormant = 0)                      |
| Each MAC address you track (32 at most)    | present on the network                                                       |

Add them from the **Discovery** page. The other clients are only counted, never kept.

## How it reads

Every refresh (120 s by default, 60 to 3600 s): `GET /organizations`, the networks, the device
availabilities (access points and switches), then the clients online of each network read (the
last hour, `statuses[]=Online`). One request at a time, at least 250 ms apart: 4 per second at most,
under the 10 per second per organization of the API. Only `GET`: never a configuration change, a
reboot nor any other request.

The networks read: the ones you type (ID or exact name, 10 at most), else every network with
access points when there are 10 at most. With more, the status asks you to choose them, and the
presence stays unknown meanwhile.

## Presence

- Listed online in a client list: **present** at once.
- Missing from **complete** lists for longer than the away delay (5 min by default, 0 to 60): **away**.
- A list not read, cut (more than 5 pages, a network typed not found, more than 10 networks), or an
  entry that cannot be read: the presence stays **unknown**, never "away".
- After a start, an address never seen is said away only after a full delay of complete lists.

A phone often uses a private Wi-Fi address per network: copy the one shown in its Wi-Fi settings
for your network. The Dashboard updates the status of the clients with some delay: keep a few
minutes of away delay.

## Errors and limits

- **Key refused** (HTTP 401 on `GET /organizations` only): Gladys stops trying until you save
  another key or click **Test the connection**. A 401 or 403 on another request is never taken
  for a refusal: that value stays unknown and the others go on.
- **429 or 5xx**: every read pauses (at least 60 s, the `Retry-After` of the API when longer, 6 h at
  most), even across a restart.
- **API disabled** for the organization, or an organization ID not seen by the key: said in the
  status.
- The key is kept by Gladys in its database, sent only in the `Authorization` header to the API of
  the region chosen (and, on a redirect, to an `n123` host of the same Meraki domain over HTTPS only). It
  is never written in the logs, the status nor `/data`; a refused key is only remembered as two
  8-bit salted marks.
- Answers are bounded (4 MB per page, 5 pages per list, 20 s per request).

Cisco Meraki and its logo are trademarks of Cisco Systems, Inc.
