# Server-side request forgery

## Defect

`POST /preview` used to pass the submitted URL straight to `fetch`. This Node process then requested whatever address the form contained, including loopback, private networks, link-local, and cloud metadata.

Pointed at this app, `http://127.0.0.1:3000/internal` would come back as a preview card whose text is the body of `GET /internal`. Pointed at `http://169.254.169.254/latest/meta-data/`, the same process would request the cloud metadata address.

Node's fetch only speaks http(s), so a `file:` URL already failed before this patch. The hole that worked was an http(s) URL aimed at a blocked address.

## Trigger (this app only)

Unpatched, this asks the server to fetch itself:

```bash
curl -sS -X POST http://127.0.0.1:3000/preview \
  --data-urlencode 'url=http://127.0.0.1:3000/internal'
```

The unpatched server would return HTTP 200 and a card built from the `GET /internal` response.

The same form field with `http://169.254.169.254/latest/meta-data/` would send the preview request to the metadata address.

That is the old behavior of this app. Do not aim a preview at anyone else's network.

## Patch

- Only `http` and `https`, and no username or password in the URL.
- The host that is checked is the parsed one. Node already rewrites decimal, hex, and shorthand spellings into one address.
- Refuse loopback (`127.0.0.0/8`, `::1`), private (`10/8`, `172.16/12`, `192.168/16`), link-local (`169.254/16`, which includes `169.254.169.254`), shared address space `100.64/10`, and other non-global ranges. IPv6 addresses that carry a blocked IPv4 address are refused too.
- Refuse `localhost` and names ending in `.localhost`, `.local`, or `.internal`.
- Resolve other names and refuse them if any answer is in those ranges. The connection uses the address that was allowed, so a later DNS answer cannot swap in a blocked one.
- Redirects are not followed automatically. Each `Location` is checked the same way. A public page cannot send the next request to a blocked address.

## Why a normal public URL still works

`https://example.com` is `https`, and its name resolves to a public address, so the process requests that address. A redirect is followed only when the next URL also passes the same check. A redirect onto loopback, a private address, or metadata is refused.

## What changed

`server.js` no longer calls `fetch` on the raw form field. It checks the address, dials only an allowed address, and repeats the check on every redirect.

## Verification

Ran on this machine on Monday, Dec 7, 2026, around 8:26 PM EST. `docker` is not installed, so this was Node rather than Compose.

`npm install` inside the project store fails here because that filesystem rejects the symlinks npm uses for command links. The same files were installed with `npm install --omit=dev` in `/tmp/club-link-cards`, then `node server.js` (port 3000). A normal clone does not have that symlink limit.

| Check | Result |
| --- | --- |
| `GET /health` | 200 `{"ok":true}` |
| `GET /` | 200 |
| `POST /preview` with `https://example.com` | 200 in 0.04s. Card title "Example Domain". |
| `POST /preview` with `http://127.0.0.1:3000/internal` | 400 in 0.001s. Body says "That URL is not allowed." The private note was not in the response. |
| `POST /preview` with `http://127.0.0.1:3999/secret` while a listener sat on that port | 400. The listener received 0 requests. |
| `POST /preview` with `http://169.254.169.254/latest/meta-data/` | 400 in 0.002s. "That URL is not allowed." |
| `POST /preview` with `file:///etc/passwd` | 400. "That URL is not allowed." |

A local stand-in, with no other network: a name that resolves to `127.0.0.1` is refused before any request; a public URL that redirects to `http://127.0.0.1/internal` is refused after that first hop; a public URL that redirects to another public URL is fetched and the title is kept.
