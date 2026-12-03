# GitHanger

GitHanger is a local git + agent workflow tool for managing AI coding sessions, worktrees, branches, diffs and repo state from both a CLI and a local dashboard.

Once you start using multiple coding agents seriously, the workflow gets chaotic fast:
- parallel sessions
- temporary worktrees
- branches per task
- local diffs everywhere
- unclear commit/push state
- no easy way to see what each agent actually changed

GitHanger makes that visible, and lets two people pair their worktrees when they need to.

## Contents

- [What GitHanger gives you](#what-githanger-gives-you)
- [Install](#install)
- [Quick start](#quick-start)
- [Multiplayer (pilot)](#multiplayer-pilot)
- [Configuration](#configuration)
- [CLI reference](#cli-reference)
- [Dashboard](#dashboard)
- [Storage and privacy](#storage-and-privacy)
- [Development](#development)
- [Release / npm publish](#release--npm-publish)

## What GitHanger gives you

- **CLI + local dashboard** for the same workspace
- **Tracked agent sessions** (Claude, Codex, Copilot, OpenCode) with repo, branch, worktree, provider and event history
- **Managed worktrees** for agent runs, so each agent works on its own branch
- **Branch explorer** with search and creation from an existing source branch
- **Worktree git actions** from the dashboard: stage, unstage, discard, commit, pull, push
- **Diff visibility** so you can see what an agent changed before deciding what to keep
- **Session inspection** in the browser and the terminal
- **Multiplayer pilot**: pair your worktree with a teammate's, chat from the dashboard or a terminal UI, and propose edits and commits that the other person must approve

## Install

Requires Node.js 20.19+, 22.13+ or 24+, and `git`.

```bash
npm install -g githanger
```

One-off usage:

```bash
npx githanger --help
```

`githanger start` works straight after a global install: the package bundles the CLI, the API server and the dashboard, so you don't need to clone the repo.

## Quick start

```bash
# 1. Register a repo
cd /path/to/your/repo
githanger init

# 2. Start the API server + dashboard
githanger start
# → open http://127.0.0.1:5173

# 3. Start a tracked agent session in its own worktree
githanger run

# 4. Check on sessions from the terminal
githanger status
githanger inspect <session-name-or-id>
```

## Multiplayer (pilot)

Multiplayer pairs **two** tracked sessions on **two** laptops working in clones of the same GitHub repository. You can message each other, and either person can propose an edit or ask the other to commit; nothing touches a worktree until its owner approves it.

It is off until you configure it. Without the two variables below, the rest of GitHanger works exactly as before.

### What you need

| | |
| --- | --- |
| **A relay** | One small Node service that both laptops can reach over HTTPS. It checks both people against GitHub and passes messages between them. Run it yourself; see [relay/README.md](relay/README.md). There is no public default relay. |
| **A GitHub token on each laptop** | Each person needs their own token. Use a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new) limited to the one repository, with a short expiry. The relay only uses it to read your profile and the repository, to confirm your account can push to it. |
| **A GitHub.com repository** | Both clones need a GitHub.com `origin` (HTTPS or SSH), and both people need write access to it. |
| **A tracked session on each side** | Start one with `githanger run` (or use an existing one). Multiplayer is per session, so it uses that session's worktree and branch. |

### Setup

On **each** laptop, export the variables in the shell that starts GitHanger, then start it (restart it if it's already running):

```bash
export GITHANGER_RELAY_URL="https://relay.example.com"     # your relay's origin, no path
export GITHANGER_GITHUB_TOKEN="github_pat_…"                # this person's own token
githanger start
```

`GITHANGER_RELAY_URL` must be a bare HTTPS origin (no path, query or credentials). Plain `http://` is only accepted for `localhost`, `127.0.0.1` or `[::1]`, for local testing.

Keep the token out of shell history and dotfiles you share (for example, load it from a password manager). Never paste it into the dashboard or send it as a chat message. GitHanger removes it from the environment of every agent it launches, so agents can't read it.

### Pair up

1. **Host:** in the dashboard, open **Multiplayer** (or press `G` then `M`), pick your session, and choose **Host**. You can restrict the invite to your teammate's GitHub login (recommended). Share the invite code privately; it works once and expires after 10 minutes.
2. **Guest:** open **Multiplayer**, pick your own session in the same repository, choose **Join** and paste the invite.
3. Both sides now see each other's name, provider and branch, plus how you're connected (see below).

From a terminal instead:

```bash
githanger status                                   # find your session id
githanger multiplayer host <session-id> --invitee <teammate-login>
githanger multiplayer join <session-id>            # prompts for the invite
githanger multiplayer view                         # full-screen terminal UI
```

### Same Wi‑Fi: direct, encrypted link

Once you're paired, the two laptops try to connect to each other directly over the local network:

- They swap one-time X25519 keys through the GitHub-verified relay room, then the guest connects straight to the host.
- Traffic on the direct link is encrypted with AES-256-GCM using fresh keys for every connection, so old traffic can't be replayed. Only private-network addresses (10.x, 172.16–31.x, 192.168.x, IPv6 unique-local) are accepted.
- Both screens show a short **link code**, like `EAA3-FDE8`. Read it out to each other; if the codes differ, disconnect. This is what protects you if the relay itself can't be trusted.
- Messages and requests sent over the direct link are marked **direct** and never pass through the relay.

If the laptops can't reach each other (different networks, guest or office Wi‑Fi that isolates devices, a firewall, or the teammate has direct links turned off), both sides fall back to the relay within a few seconds and say why. If a direct link drops, the guest retries, and the relay carries traffic in the meantime.

**macOS firewall:** the first time a laptop hosts, macOS may ask whether `node` may accept incoming connections. Allow it for direct links. If you deny it, multiplayer still works through the relay. To write a firewall rule for one fixed port, set `GITHANGER_DIRECT_PORT`. To turn direct links off entirely, set `GITHANGER_DIRECT=0`.

### Proposing edits and commits

Either person can send the other:

- **An edit:** a patch of your tracked changes (staged and unstaged, compared with `HEAD`), optionally limited to some files. Choose **Propose edit** in the dashboard, or run `githanger multiplayer propose-edit -t "title" [files…]`.
- **A commit request:** "please commit what you have staged, with this message". Choose **Request commit**, or run `githanger multiplayer propose-commit "message"`.

The receiving person (the owner of the worktree) sees the exact diff and decides:

| | Edit | Commit request |
| --- | --- | --- |
| **What the owner reviews** | The proposed patch | Their own staged changes, as they are right now |
| **On approve** | Checked with `git apply --check`, then applied **and staged**. Nothing is committed. | Committed locally with the requested message and a `Proposed-by:` trailer. **Nothing is pushed.** |
| **Safety check** | If the patch no longer applies, nothing is written and the request is marked failed. | The approval is tied to the exact staged tree the owner reviewed. If anything else gets staged first, the approval is refused. |

Approve or reject from:
- **the dashboard:** **Approve & apply** / **Approve & commit locally**, or **Reject**
- **the terminal UI:** `^y`, then `y` to confirm; `^n` rejects
- **the CLI:** `githanger multiplayer requests`, then `approve <id>` or `reject <id>`. `approve` always asks for confirmation in an interactive terminal and has no `--yes` flag, so an agent can't approve its own proposal.

Rules that always apply:
- Patches that add binary files, touch symlinks, rename or copy files, or reach outside the repository or into `.git` are refused automatically.
- Patch size: about **20 KB** through the relay, **256 KB** over a direct link.
- Pending requests expire after **15 minutes**. A request is applied at most once and is never retried after a dropped connection.
- A worktree that has switched branches since pairing refuses all changes until you reconnect.

### Terminal UI keys (`githanger multiplayer view`)

| Key | Action |
| --- | --- |
| `Enter` | Send the message |
| `^y`, then `y` | Approve the oldest pending request (any other key cancels) |
| `^n` | Reject the oldest pending request |
| `^r` | Ask Codex to draft a reply to the latest teammate message (Codex sessions only) |
| `^u` | Clear the input |
| `^a` / `^e`, `Home` / `End` | Move to the start / end of the input |
| `PgUp` / `PgDn` | Scroll the conversation |
| `^c` | Quit the view (you stay in the room) |

Set `NO_COLOR=1` for a colourless UI.

### Codex reply drafts

With Codex installed and signed in, a Codex session can draft a reply to a teammate's message. It runs as a separate, read-only Codex turn in your worktree. The draft lands in your input box; you review, edit and send it yourself.

### What is shared, and with whom

- **Shared with your teammate:** your session's name, provider and branch; messages you send; patches you propose; the result of their requests.
- **Seen by the relay:** everything above that isn't sent over a direct link, plus your GitHub login (checked at join). It keeps a short recent feed in memory only (64 messages / 256 KB per room) and forgets rooms after 10 idle minutes or 4 hours.
- **Never shared:** terminal output, files you didn't put in a proposal, credentials. Nothing is pushed for you.

Messages from your teammate are shown as text. Agents only see them if you paste them in yourself.

### Limits of the pilot

- Two people per room, one room at a time per GitHanger instance.
- The relay keeps rooms in memory, so restarting it ends every room; reconnect afterwards.
- Messages are limited to 4 KB.
- The link code only protects you if you actually compare it.
- Not yet built: sharing a live agent conversation between the two laptops.

### Troubleshooting

| Message | Fix |
| --- | --- |
| *Set a repository-scoped GITHANGER_GITHUB_TOKEN before starting GitHanger.* | Export the token in the shell, then restart `githanger start`. |
| *Set GITHANGER_RELAY_URL to a trusted HTTPS relay origin…* | Use `https://host` with no path. `http://` is only allowed for loopback. |
| *The selected repository needs a GitHub.com origin (HTTPS or SSH).* | Check `git remote get-url origin`. |
| *Could not reach the multiplayer relay.* | The relay is down or unreachable from this network. |
| *This invite is reserved for a different GitHub account.* | The host restricted the invite to another login. Ask for a new one. |
| *That invite is invalid, already used or expired.* | Invites work once and last 10 minutes. Ask for a new one. |
| *Could not reach the local multiplayer API. Is GitHanger running?* | Run `githanger start` first. The CLI commands talk to it. |
| The link stays on **relay** on the same Wi‑Fi | The network isolates devices, a firewall blocked the port, or one side set `GITHANGER_DIRECT=0`. The status line says which. |
| *This proposal is too large for the relay…* | Connect directly on the same network, or propose fewer files. |
| *Codex could not draft a reply.* | Install Codex and sign in (`codex login`) on this laptop. |

## Configuration

All settings are environment variables, read by the process that runs `githanger start` (or `githanger serve`). Restart GitHanger after changing them.

### General

| Variable | Default | Meaning |
| --- | --- | --- |
| `GITHANGER_PORT` | `4545` | Port for the local API server. Same as `--port`. |
| `GITHANGER_HOST` | `127.0.0.1` | Interface the API server binds to. Same as `--host`. Keep it on loopback. |
| `GITHANGER_WEB_PORT` | `5173` | Port for the dashboard. Same as `--web-port`. The API only accepts browser requests from this dashboard origin. |
| `GITHANGER_DB` | `~/.githanger/githanger.sqlite` | Path to the SQLite database of repos and sessions. |
| `GITHANGER_DEBUG` | unset | Set to `1` to print full stack traces on CLI errors instead of one `error:` line. |
| `NO_COLOR` | unset | Any value turns off colour in the multiplayer terminal UI. |

### Multiplayer

| Variable | Default | Meaning |
| --- | --- | --- |
| `GITHANGER_RELAY_URL` | **required for multiplayer** | Origin of your relay, e.g. `https://relay.example.com`. HTTPS only, except on loopback. |
| `GITHANGER_GITHUB_TOKEN` | **required for multiplayer** | This person's GitHub token, scoped to the one repository. Sent only to the relay, and only when hosting or joining. Removed from agents' environments. |
| `GITHANGER_DIRECT` | on | Set to `0` to never open a direct link; everything goes through the relay. |
| `GITHANGER_DIRECT_PORT` | random free port | Fixed port the host listens on for direct links, useful for a firewall rule. |
| `GITHANGER_DIRECT_ALLOW_LOOPBACK` | unset | Set to `1` to allow direct links over `127.0.0.1`. Only for testing two instances on one machine. |

Relay operators: the relay has its own settings (`RELAY_HOST`, `RELAY_PORT`, `RELAY_TRUST_PROXY`); see [relay/README.md](relay/README.md#configuration).

## CLI reference

| Command | What it does |
| --- | --- |
| `githanger init [--repo <path>] [--name <name>]` | Register a repo (default: the current folder). |
| `githanger run [--repo <path>] [--branch <name>] [--name <name>] [--provider claude\|codex\|copilot\|opencode]` | Start a tracked agent session in its own worktree. Prompts for anything you leave out. |
| `githanger start [--port <port>] [--host <host>] [--web-port <port>]` | Start the API server and dashboard. Logs go to `~/.githanger/`. |
| `githanger serve [--port <port>]` | Run only the API server (source checkout / advanced use). |
| `githanger status` | List tracked sessions: name, provider, branch, paths, process state, last activity. |
| `githanger inspect <name-or-id> [--events <count>]` | Show one session's summary, recent events and current diff. |
| `githanger multiplayer host <session-id> [--invitee <login>]` | Open a room for a session and print the invite. |
| `githanger multiplayer join <session-id>` | Join a room; prompts for the invite without echoing it. |
| `githanger multiplayer view` | Open the full-screen terminal UI. |
| `githanger multiplayer send <message>` | Send a message to your teammate. |
| `githanger multiplayer propose-edit -t <title> [files…]` | Propose your tracked changes as an edit. |
| `githanger multiplayer propose-commit <message>` | Ask your teammate to commit what they have staged. |
| `githanger multiplayer requests` | List change requests in the room. |
| `githanger multiplayer approve <request-id>` | Review and approve an incoming request (asks for confirmation). |
| `githanger multiplayer reject <request-id>` | Reject an incoming request. |
| `githanger multiplayer leave` | Leave the room. This closes it for both of you. |

The `multiplayer` commands talk to the running `githanger start` instance, so start it first. Errors print as one line and exit with code 1.

## Dashboard

Open `http://127.0.0.1:5173` after `githanger start`.

- **Repositories:** registered repos, branches (search, sorted by newest, create from a source branch) and worktrees (dirty counts, swap-based jump, open, remove managed worktrees).
- **Worktree:** staged and unstaged diffs; stage, unstage, discard, commit, pull (with upstream checks) and push (sets the upstream on first push); recent commits.
- **Sessions:** filter by state, select several at once, and open a session's timeline, metadata and approval state.
- **Multiplayer:** host or join, chat, the connection status and link code, and incoming and outgoing change requests with their diffs.

Keyboard: `G` then `R` (repositories), `S` (sessions) or `M` (multiplayer). Light, dark or system appearance from the sidebar.

## Storage and privacy

- Sessions, repos and events are stored locally in SQLite (default `~/.githanger/githanger.sqlite`).
- Runtime logs from `githanger start` are written to `~/.githanger/`.
- The API server only listens on loopback by default and only accepts browser requests from the local dashboard.
- Nothing leaves your machine unless you use multiplayer, and then only what's described in [What is shared](#what-is-shared-and-with-whom).

## Development

```bash
git clone https://github.com/Skriller18/GitHanger.git
cd GitHanger
npm run setup        # checks Node, installs, builds and npm-links the CLI
npm run start        # API server + Vite dev dashboard
```

Monorepo layout:

- `packages/cli`: the published `githanger` CLI, including the multiplayer terminal UI
- `packages/server`: the local Fastify API (sessions, worktrees, multiplayer, direct links, approvals)
- `packages/web`: the React dashboard
- `packages/shared`: shared utilities and types
- `relay`: the standalone multiplayer relay (no dependencies)

Commands:

```bash
npm run build                                      # TypeScript build + dashboard build
npm run typecheck
npm run -w @githanger/web lint                     # only the dashboard has an ESLint config so far
npm --prefix relay test                            # relay tests (GitHub is mocked)
node --test packages/server/test/*.test.mjs        # multiplayer, direct-link and approval tests
```

To try multiplayer on one machine, run a local relay (`npm --prefix relay start`, then `GITHANGER_RELAY_URL=http://127.0.0.1:8787`) and two GitHanger instances with different `GITHANGER_PORT`, `GITHANGER_WEB_PORT` and `GITHANGER_DB`. Add `GITHANGER_DIRECT_ALLOW_LOOPBACK=1` to exercise the direct link. A local relay still checks real GitHub tokens.

## Release / npm publish

```bash
npm run pack:cli:dry     # list package contents
npm run pack:cli         # build a local tarball
npm version <patch|minor> --workspace githanger
npm run publish:cli
```

`prepack` builds everything and bundles the server and dashboard into `packages/cli/vendor/`. That folder is generated; don't commit it.

Latest published package: `githanger@0.1.2`. Multiplayer is not in 0.1.2; it ships in the next release.
