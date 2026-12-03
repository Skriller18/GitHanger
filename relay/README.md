# GitHanger relay

A standalone Node.js 24 service for two-person GitHanger multiplayer rooms. It checks both people against GitHub, then passes structured text between them. It has no dependencies, database or GitHub app secret, and it never runs commands, attaches to terminals or transfers files.

Both laptops need to reach the same relay. When they're on the same network, GitHanger also opens a direct, encrypted link between them, and traffic on that link bypasses the relay. The relay still carries the key exchange and everything else.

## Contents

- [Run locally](#run-locally)
- [Point GitHanger at it](#point-githanger-at-it)
- [Deploy behind HTTPS](#deploy-behind-https)
- [Configuration](#configuration)
- [Limits](#limits)
- [Security model](#security-model)
- [HTTP API](#http-api)

## Run locally

From the repository root:

```sh
npm --prefix relay start     # listens on http://127.0.0.1:8787
npm --prefix relay test
```

The tests use an ephemeral loopback server and an injected GitHub fetch; they never call GitHub. A locally running relay does call GitHub, so it needs real tokens.

## Point GitHanger at it

On each laptop, in the shell that starts GitHanger:

```sh
export GITHANGER_RELAY_URL="https://relay.example.com"   # or http://127.0.0.1:8787 for local testing
export GITHANGER_GITHUB_TOKEN="github_pat_…"              # each person's own repo-scoped token
githanger start
```

The URL must be a bare origin: no path, query or credentials. GitHanger accepts plain HTTP only for `localhost`, `127.0.0.1` and `[::1]`, and refuses redirects so a token is never forwarded elsewhere. See the [main README](../README.md#multiplayer-pilot) for the full multiplayer setup.

## Deploy behind HTTPS

Run one long-running instance under a process supervisor, and terminate HTTPS at a trusted reverse proxy or platform edge:

- Keep the relay's own listener private and reachable only from that edge. Never expose its HTTP port to clients.
- The edge must forward the `Authorization` header and JSON body unchanged, and must not cache responses.
- Keep request headers and bodies out of access logs, tracing and error capture. They contain GitHub tokens, room tokens and message text.
- Disable core dumps and other automatic memory captures where you can.
- Allow outbound HTTPS to `api.github.com`.
- Don't run replicas behind a load balancer, and don't use request-isolated (serverless) workers. Rooms live in one process's memory.

Example with systemd and Caddy on a small VM:

```ini
# /etc/systemd/system/githanger-relay.service
[Service]
ExecStart=/usr/bin/node /opt/githanger/relay/server.mjs
Environment=RELAY_HOST=127.0.0.1
Environment=RELAY_PORT=8787
Environment=RELAY_TRUST_PROXY=1
DynamicUser=yes
LimitCORE=0
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```caddy
# /etc/caddy/Caddyfile: Caddy obtains the certificate; it writes no access log unless you add one
relay.example.com {
	reverse_proxy 127.0.0.1:8787 {
		header_up X-Real-IP {remote_host}
	}
}
```

`RELAY_TRUST_PROXY=1` is only safe here because Caddy **overwrites** `X-Real-IP` and the relay port isn't reachable directly. Leave it at `0` with any edge that doesn't do both.

Restarting the relay ends every room. People reconnect with a fresh invite.

## Configuration

| Environment variable | Default | Meaning |
| --- | --- | --- |
| `RELAY_HOST` | `127.0.0.1` | Bind IP. Use `0.0.0.0` only on an ingress-restricted interface or container. |
| `RELAY_PORT` | `PORT`, otherwise `8787` | Internal HTTP port. |
| `RELAY_TRUST_PROXY` | `0` | Set to `1` only if the private edge **overwrites** `X-Real-IP` with one validated client IP and direct access is blocked. Otherwise admission rate limiting uses the socket address, which may be shared by all edge clients. |

## Limits

| | Default |
| --- | --- |
| Room lifetime | 4 hours maximum, closed after 10 idle minutes |
| Invite | Single use, expires after 10 minutes |
| Peer shown as online | Seen within the last 30 seconds |
| Rooms per relay | 128 |
| History per room | 64 messages and 256 KiB of text, oldest dropped first |
| Message size (UTF-8) | 4 KiB for `message`, `reply` and `decision`; 24 KiB for `request`; 1 KiB for `signal` |
| Request body | 32 KiB |
| Admission | 30 attempts per minute per client IP; 16 GitHub checks in flight across the process |
| Per participant | 120 polls and 30 sends per minute |

Add edge connection and rate limits for extra protection.

## Security model

- **Admission:** create and join verify the user with GitHub's `GET /user`, then require `permissions.push === true` on `GET /repos/{owner}/{repo}`. Join must match the room's numeric GitHub repository ID, not just its name. GitHub tokens are used only for admission and are never stored.
- **Secrets at rest:** the relay keeps hashes of room tokens and invites, not the raw values. Rooms and message bodies live only in process memory.
- **What the relay can see:** message text, change-request patches and key-exchange signals that go through it, plus GitHub logins and display metadata. TLS protects transit to the edge, but it is not end-to-end encryption between participants.
- **Direct links:** GitHanger's same-network direct link is encrypted end to end between the two laptops. Its keys are exchanged through the relay, so a malicious relay operator could try to sit in the middle. Both GitHanger UIs show a link code derived from the keys; if the two people compare it and it matches, the link is safe from the relay.
- **Revocation:** GitHub permissions are checked at admission only. Either participant can close the room, which revokes both room tokens immediately.
- **Untrusted content:** peer metadata and message text are client-supplied. Clients must render them as text and never execute them.

## HTTP API

Send POST bodies with `Content-Type: application/json`. Put credentials only in the specified location, not in URLs. All responses use `Cache-Control: no-store`.

| Method and route | Bearer credential | JSON body | Success |
| --- | --- | --- | --- |
| `POST /rooms` | GitHub user token | `{repo, host, invitee?}` | `201 {id, token, invite, repo}` |
| `POST /rooms/join` | GitHub user token | `{invite, repo, guest}` | `200 {id, token, repo}` |
| `GET /rooms/:id` | Room token | None | `200` snapshot |
| `POST /rooms/:id` | Room token | `{action: "send", text, kind?}` | `200` snapshot |
| `POST /rooms/:id` | Room token | `{action: "leave"}` | `204` (no body) |

`repo` is `owner/name`, canonicalized from GitHub on each admission. `host` and `guest` are `{name, provider, branch}`, with UTF-8 limits of 80, 40 and 255 bytes respectively. These are client-supplied display fields, not verified identity or branch claims. The invite is never sent to GitHub.

**Restricting a room to one collaborator.** Pass `invitee: "octocat"` on create (`host.invitee` is also accepted; if both are sent they must match case-insensitively). Join compares the invitee against the login returned by `GET /user`, not the guest display name. A mismatch returns `403 {"error":"invitee_mismatch"}` and does not use up the invite. Omit `invitee` for a bearer invite; the GitHub and repository checks still apply. Share the invite privately either way. The first successful join uses it up.

**Credentials.** Send the GitHub token only on create and join. Use the returned room token for all polling, sending and leaving; never send the GitHub token on those requests.

**Snapshots.** A snapshot is `{online, peer, messages}`. `peer` is the other participant's metadata, or `null` before a join. `online` means the peer has joined, polled or sent recently; their metadata remains while they're offline. Messages are oldest first, as `{id, role, kind, text, at}`. `role` is `local` or `peer` relative to the room token, and `at` is Unix time in milliseconds.

**Message kinds.** Either participant may send:

| `kind` | Max UTF-8 | Used for |
| --- | --- | --- |
| `message` (default) | 4 KiB | Chat |
| `reply` | 4 KiB | A reply, e.g. a reviewed Codex draft |
| `request` | 24 KiB | A proposed edit or commit (JSON) |
| `decision` | 4 KiB | The answer to a request (JSON) |
| `signal` | 1 KiB | Direct-link key exchange (JSON) |

The relay doesn't interpret the JSON in `request`, `decision` or `signal`. `notice` is reserved for the relay and can't be sent by a client.

**Polling and errors.** Poll every 2–5 seconds while active and deduplicate messages by ID. A snapshot is a bounded history, not a durable delivery queue. Sends are not idempotent: retrying a send after an ambiguous failure can duplicate it. Errors are JSON `{error}`:

| Status | Meaning |
| --- | --- |
| `400` | Malformed request, unknown `kind`, or message over its size limit |
| `401` | Rejected credentials |
| `403` | GitHub or repository authorization failed (`github_access_denied`, `push_required`, `repository_mismatch`) or `invitee_mismatch` |
| `404` | Missing or expired room or invite |
| `413` | Request body over 32 KiB |
| `415` | Body is not JSON |
| `429` | Rate limited; back off |
| `503` | GitHub unavailable or relay at capacity; back off |

Recreate an ended room rather than retrying its token.
