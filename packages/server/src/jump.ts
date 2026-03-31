import type { FastifyInstance } from 'fastify';
import path from 'node:path';
import fs from 'node:fs';
import { z } from 'zod';
import type { Db } from './db.js';
import { git, worktreeList } from './git.js';

function meWorktreePath(repoPath: string) {
  return path.join(repoPath, '.worktrees', 'githanger', 'me');
}

async function ensureMeWorktree(repoPath: string) {
  const wtPath = meWorktreePath(repoPath);
  if (fs.existsSync(wtPath) && fs.existsSync(path.join(wtPath, '.git'))) return wtPath;

  await fs.promises.mkdir(path.dirname(wtPath), { recursive: true });
  await git(['-C', repoPath, 'worktree', 'add', wtPath]);
  return wtPath;
}

async function currentBranch(worktreePath: string) {
  const out = await git(['-C', worktreePath, 'rev-parse', '--abbrev-ref', 'HEAD']);
  return out.trim();
}

async function currentHeadSha(worktreePath: string) {
  const out = await git(['-C', worktreePath, 'rev-parse', 'HEAD']);
  return out.trim();
}

async function hasChanges(worktreePath: string) {
  const out = await git(['-C', worktreePath, 'status', '--porcelain=v1']);
  return out.trim().length > 0;
}

async function checkoutBranch(worktreePath: string, branch: string) {
  await git(['-C', worktreePath, 'checkout', branch]);
}

async function checkoutDetach(worktreePath: string, ref: string) {
  await git(['-C', worktreePath, 'checkout', '--detach', ref]);
}

async function branchExists(repoPath: string, branch: string) {
  try {
    await git(['-C', repoPath, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

export async function registerJumpApi(app: FastifyInstance, db: Db) {
  app.get('/api/repos/:id/me', async (req) => {
    const Params = z.object({ id: z.string().min(1) });
    const { id } = Params.parse((req as any).params);
    const repo = db.prepare('SELECT * FROM repos WHERE id=?').get(id) as any;
    if (!repo) return { error: 'repo_not_found' };

    const wtPath = await ensureMeWorktree(repo.path);
    const branch = await currentBranch(wtPath);
    const dirty = await hasChanges(wtPath);
    return { ok: true, meWorktreePath: wtPath, branch, dirty };
  });

  app.post('/api/repos/:id/jump', async (req, reply) => {
    const Params = z.object({ id: z.string().min(1) });
    const Body = z.object({ worktreePath: z.string().min(1) });
    const { id } = Params.parse((req as any).params);
    const { worktreePath } = Body.parse((req as any).body);

    const repo = db.prepare('SELECT * FROM repos WHERE id=?').get(id) as any;
    if (!repo) return reply.code(404).send({ error: 'repo_not_found' });

    const worktrees = await worktreeList(repo.path);
    const target = worktrees.find((wt) => wt.path === worktreePath);
    if (!target) {
      return reply.code(400).send({ error: 'invalid_worktree', message: 'Worktree does not belong to this repository.' });
    }

    if (worktreePath === repo.path) {
      return reply.code(400).send({ error: 'invalid_worktree', message: 'Cannot jump using the main repository worktree itself.' });
    }

    const mainBranch = await currentBranch(repo.path);
    const targetBranch = await currentBranch(worktreePath);

    if (mainBranch === 'HEAD') {
      return reply.code(400).send({ error: 'main_detached', message: 'Main repository is in detached HEAD state. Attach it to a branch before jumping.' });
    }
    if (targetBranch === 'HEAD') {
      return reply.code(400).send({ error: 'target_detached', message: 'Target worktree is in detached HEAD state. Only branch-backed worktrees can be jumped.' });
    }
    if (mainBranch === targetBranch) {
      return reply.code(400).send({ error: 'same_branch', message: `Both locations are already on ${mainBranch}.` });
    }
    if (!(await branchExists(repo.path, mainBranch)) || !(await branchExists(repo.path, targetBranch))) {
      return reply.code(400).send({ error: 'missing_branch', message: 'Both source and target branches must exist locally before jumping.' });
    }

    const mainDirty = await hasChanges(repo.path);
    const targetDirty = await hasChanges(worktreePath);
    if (mainDirty || targetDirty) {
      return reply.code(400).send({
        error: 'dirty_worktree',
        message: 'Jump requires clean working trees in both the main repo and the target worktree.',
        mainDirty,
        targetDirty,
      });
    }

    const targetHead = await currentHeadSha(worktreePath);

    try {
      await checkoutDetach(worktreePath, targetHead);
      await checkoutBranch(repo.path, targetBranch);
      try {
        await checkoutBranch(worktreePath, mainBranch);
      } catch (error) {
        try {
          await checkoutBranch(repo.path, mainBranch);
        } catch {
          // best-effort rollback; preserve original failure below
        }
        try {
          await checkoutBranch(worktreePath, targetBranch);
        } catch {
          // best-effort rollback; preserve original failure below
        }
        throw error;
      }
    } catch (e: any) {
      return reply.code(500).send({ error: 'jump_failed', message: e?.message ?? String(e) });
    }

    return {
      ok: true,
      mainWorktreePath: repo.path,
      worktreePath,
      fromMainBranch: mainBranch,
      fromWorktreeBranch: targetBranch,
      toMainBranch: targetBranch,
      toWorktreeBranch: mainBranch,
    };
  });
}
