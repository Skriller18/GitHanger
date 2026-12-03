# githanger

GitHanger CLI: manage local git worktrees and tracked AI agent sessions (Claude, Codex, Copilot, OpenCode) from the terminal and a bundled local dashboard, and pair your worktree with a teammate's.

Full documentation: [github.com/Skriller18/GitHanger](https://github.com/Skriller18/GitHanger#readme)

## Install

Requires Node.js 20.19+, 22.13+ or 24+, and `git`.

```bash
npm install -g githanger
```

Or one-off: `npx githanger --help`

The package bundles the CLI, the API server and the dashboard, so `githanger start` works without cloning the repo.

## Typical flow

```bash
cd ~/projects/my-repo
githanger init           # register the repo
githanger start          # API + dashboard → http://127.0.0.1:5173
githanger run            # start a tracked agent session in its own worktree
githanger status         # list sessions
githanger inspect my-session
```

## Commands

| Command | What it does |
| --- | --- |
| `githanger init [--repo <path>] [--name <name>]` | Register a repo (default: the current folder). |
| `githanger run [--repo <path>] [--branch <name>] [--name <name>] [--provider claude\|codex\|copilot\|opencode]` | Start a tracked agent session in its own worktree. Prompts for anything you leave out. |
| `githanger start [--port <port>] [--host <host>] [--web-port <port>]` | Start the API server and dashboard. |
| `githanger serve [--port <port>]` | Run only the API server (source checkout / advanced use). |
| `githanger status` | List tracked sessions. |
| `githanger inspect <name-or-id> [--events <count>]` | Show a session's summary, recent events and current diff. |
| `githanger multiplayer host <session-id> [--invitee <login>]` | Open a room for a session and print the invite. |
| `githanger multiplayer join <session-id>` | Join a room; prompts for the invite. |
| `githanger multiplayer view` | Full-screen terminal UI for the room. |
| `githanger multiplayer send <message>` | Send a message to your teammate. |
| `githanger multiplayer propose-edit -t <title> [files…]` | Propose your tracked changes as an edit. |
| `githanger multiplayer propose-commit <message>` | Ask your teammate to commit what they have staged. |
| `githanger multiplayer requests` | List change requests in the room. |
| `githanger multiplayer approve <request-id>` | Review and approve an incoming request (always asks for confirmation). |
| `githanger multiplayer reject <request-id>` | Reject an incoming request. |
| `githanger multiplayer leave` | Leave the room. This closes it for both of you. |

The `multiplayer` commands talk to the running `githanger start` instance. Errors print as one `error:` line with exit code 1; set `GITHANGER_DEBUG=1` for a stack trace.

## Multiplayer (pilot)

Pair your session with a teammate working in a clone of the same GitHub repository: chat, propose edits, and ask each other to commit. Nothing changes in a worktree until its owner approves the exact diff. Approved edits are applied and staged only; approved commits stay local and are never pushed.

It needs a relay that both of you can reach (you run it yourself; see the [relay docs](https://github.com/Skriller18/GitHanger/blob/main/relay/README.md)), and each person's own GitHub token scoped to that repository:

```bash
export GITHANGER_RELAY_URL="https://relay.example.com"
export GITHANGER_GITHUB_TOKEN="github_pat_…"
githanger start
```

On the same Wi‑Fi, the two laptops also open a direct, encrypted link and show a short link code to compare. Otherwise everything goes through the relay. In the terminal UI, `^y` then `y` approves and `^n` rejects.

See the [multiplayer guide](https://github.com/Skriller18/GitHanger#multiplayer-pilot) for setup, what is shared, limits and troubleshooting.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `GITHANGER_PORT` | `4545` | API server port (`--port`). |
| `GITHANGER_HOST` | `127.0.0.1` | API server bind address (`--host`). |
| `GITHANGER_WEB_PORT` | `5173` | Dashboard port (`--web-port`). |
| `GITHANGER_DB` | `~/.githanger/githanger.sqlite` | SQLite database path. |
| `GITHANGER_DEBUG` | unset | `1` prints full stack traces on errors. |
| `GITHANGER_RELAY_URL` | required for multiplayer | Your relay's HTTPS origin (HTTP only on loopback). |
| `GITHANGER_GITHUB_TOKEN` | required for multiplayer | Your repo-scoped GitHub token. Removed from launched agents' environments. |
| `GITHANGER_DIRECT` | on | `0` turns off direct Wi‑Fi links. |
| `GITHANGER_DIRECT_PORT` | random | Fixed port for direct links (for a firewall rule). |
| `GITHANGER_DIRECT_ALLOW_LOOPBACK` | unset | `1` allows direct links on `127.0.0.1` (testing only). |
| `NO_COLOR` | unset | Turns off colour in the terminal UI. |

Set these in the shell that runs `githanger start`, and restart it after changes.

## Local storage

- Session metadata: `~/.githanger/githanger.sqlite`
- Runtime logs from `githanger start`: `~/.githanger/`

Session data stays on your machine. Multiplayer only sends what you share explicitly.
