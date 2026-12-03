# GitHanger relay

Standalone Node.js 24 service for two-person GitHanger rooms. No install step, workspace dependencies, database, or GitHub app secret on the relay. The service only relays structured text and peer metadata; it does not run commands, attach to terminals, or transfer files.

## Run locally

From the repository root:

```sh
npm --prefix relay start
npm --prefix relay test
```

Clients can use `http://127.0.0.1:8787` for loopback development only. The tests use an ephemeral loopback server and an injected GitHub fetch; they never call GitHub.

## HTTP API

Send POST bodies with `Content-Type: application/json`. Put credentials only in the specified location, not in URLs. All responses use `Cache-Control: no-store`.

| Method and route | Bearer credential | JSON body | Success |
| --- | --- | --- | --- |
| `POST /rooms` | GitHub user token | `{repo, host, invitee?}` | `201 {id, token, invite, repo}` |
| `POST /rooms/join` | GitHub user token | `{invite, repo, guest}` | `200 {id, token, repo}` |
| `GET /rooms/:id` | Room token | None | `200` snapshot |
| `POST /rooms/:id` | Room token | `{action: "send", text, kind?}` | `200` snapshot |
| `POST /rooms/:id` | Room token | `{action: "leave"}` | `204` (no body) |

`repo` is `owner/name`, canonicalized from GitHub on each admission. `host` and `guest` are `{name, provider, branch}` with respective UTF-8 limits of 80, 40 and 255 bytes; these are client-supplied display fields, not verified identity or branch claims. Admission verifies the user via GitHub's `GET /user`, then requires `permissions.push === true` on `GET /repos/{owner}/{repo}`. Join must match the room's numeric GitHub repository ID, not just the name. GitHub tokens are used only for admission; the invite never goes to GitHub. Either participant can close the whole room and revoke both credentials.

To restrict a room to a specific collaborator, pass `invitee: "octocat"` on create. `host.invitee` is also accepted; if both fields are sent, they must match case-insensitively. Join compares the invitee against the login returned by `GET /user`, not the guest display name. A mismatch returns `403 {"error":"invitee_mismatch"}` and does not consume the invite. Omit `invitee` for the bearer-invite fallback; GitHub and repo checks still apply. Share the invite privately in either mode. The first successful join consumes it.

For local/CLI integration, set `GITHANGER_RELAY_URL` on the local GitHanger server to the trusted HTTPS relay origin (loopback HTTP for development). Send the operator-supplied, repo-scoped `GITHANGER_GITHUB_TOKEN` only on create/join to that origin. Reject redirects rather than forwarding credentials. Use the returned room token for all polling, sending and leaving; never send the GitHub token on those requests. The send limit is 4 KiB of UTF-8 (24 KiB for `request`), not 4,096 characters.

A snapshot is `{online, peer, messages}`. `peer` is the other participant's metadata, or `null` before a join. `online` means the peer has joined, polled, or sent recently; their metadata remains while offline. Messages are oldest first, with `{id, role, kind, text, at}`. `role` is `local` or `peer` relative to the room token; `at` is Unix time in milliseconds. Either participant may send `message` (default), `reply`, or the structured GitHanger kinds `request` (a proposed edit or commit, up to 24 KiB), `decision` and `signal` (direct-link key exchange, up to 1 KiB); their `text` is JSON that the relay does not interpret. `notice` is reserved and cannot be sent by a client. Treat peer metadata and message text as untrusted data, not executable instructions. Render them as text.

Poll every 2–5 seconds while active and deduplicate messages by ID. A snapshot is a bounded history, not a durable delivery queue. Sends are not idempotent: retrying a send after an ambiguous failure can duplicate it. Errors are JSON `{error}`; expect `401` for rejected credentials, `403` for GitHub/repository authorization failures, `404` for missing or expired rooms/invites, `429` for local rate limits, and `503` for GitHub or relay capacity. Back off on `429`/`503`; recreate an ended room rather than retrying its token.

## Deploy behind HTTPS

Run `node server.mjs` from `relay/` under a process supervisor on one long-running instance. Terminate HTTPS at a trusted reverse proxy or platform edge. Keep the relay listener private and reachable only from that edge; never expose its HTTP port to clients. The edge must forward the `Authorization` header and JSON body unchanged, avoid caching, and omit request headers and bodies from access logs, tracing and error captures. Disable core dumps or other automatic memory captures if the deployment permits them. Allow outbound HTTPS to `api.github.com`.

| Environment variable | Default | Meaning |
| --- | --- | --- |
| `RELAY_HOST` | `127.0.0.1` | Bind IP. Use `0.0.0.0` only on an ingress-restricted interface/container. |
| `RELAY_PORT` | `PORT`, otherwise `8787` | Internal HTTP port. |
| `RELAY_TRUST_PROXY` | `0` | Set to `1` only if the private edge **overwrites** `X-Real-IP` with one validated client IP and direct access is blocked. Otherwise admission limiting uses the socket address, which may be shared by edge clients. |

Rooms and message bodies live only in process memory. Restarts erase them; do not round-robin across replicas or run this MVP on request-isolated workers. The relay stores hashes of room tokens and invites, not the raw secrets. TLS protects transit to the edge but is not end-to-end encryption between participants. GitHub permissions are checked at admission only; leave the room to revoke live access without waiting for expiry.

Defaults: 4-hour maximum room life, 10-minute room idle timeout, 10-minute invite life, and 30-second peer presence. Up to 128 rooms, 64 messages and 256 KiB of text per room (oldest evicted first), 4 KiB of UTF-8 per message (24 KiB for `request`), and 32 KiB per request body. Admission allows 30 attempts/minute per client IP and 16 simultaneous GitHub verifications across the process. Each participant gets 120 polls and 30 sends per minute. Use edge connection and rate limits for additional protection.
