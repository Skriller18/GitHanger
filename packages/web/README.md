# @githanger/web

The GitHanger dashboard (React 19 + Vite). It talks to the local API server in `packages/server`.

## Development

From the repo root, start the API and the dashboard together:

```bash
npm run start
```

Or only the dashboard (the API must already be running on port 4545):

```bash
npm run -w @githanger/web dev
```

Default URL: `http://localhost:5173`. The API accepts browser requests only from the dashboard's origin on `GITHANGER_WEB_PORT` (default `5173`), so keep the two in step if you change ports.

### API location

The dashboard finds the API in this order:

1. `VITE_API_BASE` at build or dev time, e.g. `VITE_API_BASE=http://127.0.0.1:4646 npm run -w @githanger/web dev`
2. a `<meta name="githanger-api-base">` tag, which the bundled CLI server fills in
3. `http://127.0.0.1:4545`

## Build and lint

```bash
npm run -w @githanger/web build
npm run -w @githanger/web lint
```

## Structure

- `src/App.tsx`: shell, sidebar, routing, repositories, repo and worktree pages
- `src/SessionsPage.tsx`, `src/SessionDetailPage.tsx`, `src/BranchPage.tsx`: the other pages
- `src/MultiplayerPage.tsx`: host/join, chat, link status and change requests
- `src/DiffView.tsx`: shared diff renderer
- `src/ui.tsx`, `src/format.ts`: shared components (icons, badges, empty states, toasts) and helpers
- `src/index.css`: design tokens for light and dark appearance; `src/App.css`: layout and components

Appearance (light, dark or system) is saved in `localStorage` under `githanger-appearance`. The UI honours `prefers-reduced-motion`.
