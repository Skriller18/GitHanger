import Fastify from 'fastify';
import cors from '@fastify/cors';
import { openDb } from './db.js';
import { registerApi } from './api.js';
import { registerSessionApi } from './sessions.js';
import { registerJumpApi } from './jump.js';
import { registerBranchApi } from './branches.js';
import { registerWorktreeAdminApi } from './worktrees.js';
import { registerSessionAdminApi } from './session_admin.js';
import { registerWorktreeGitApi } from './worktree_git.js';
import { registerWorktreeFileApi } from './worktree_files.js';
import { registerMultiplayerApi } from './multiplayer.js';

const PORT = Number(process.env.GITHANGER_PORT ?? 4545);
const HOST = process.env.GITHANGER_HOST ?? '127.0.0.1';
const webPort = process.env.GITHANGER_WEB_PORT ?? '5173';
const allowedOrigins = new Set([`http://127.0.0.1:${webPort}`, `http://localhost:${webPort}`, `http://[::1]:${webPort}`]);

const db = openDb(process.env.GITHANGER_DB);

const app = Fastify({ logger: true });
await app.register(cors, { origin: (origin, callback) => callback(null, Boolean(origin && allowedOrigins.has(origin))) });

app.get('/health', async () => ({ ok: true, name: 'githanger-server' }));

app.get('/api/sessions', async () => {
  const rows = db.prepare('SELECT * FROM sessions ORDER BY startedAt DESC').all();
  return { sessions: rows };
});

app.get('/api/sessions/:id/events', async (req) => {
  const { id } = req.params as { id: string };
  const rows = db
    .prepare('SELECT ts, sessionId, kind, message FROM events WHERE sessionId=? ORDER BY ts DESC LIMIT 200')
    .all(id);
  return { events: rows };
});

await registerApi(app, db);
await registerSessionApi(app, db);
await registerJumpApi(app, db);
await registerBranchApi(app, db);
await registerWorktreeAdminApi(app, db);
await registerWorktreeGitApi(app, db);
await registerWorktreeFileApi(app, db);
await registerSessionAdminApi(app, db);
await registerMultiplayerApi(app, db, allowedOrigins);

await app.listen({ port: PORT, host: HOST });
app.log.info(`githanger-server listening on http://${HOST}:${PORT}`);
