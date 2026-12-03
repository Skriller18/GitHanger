// Proposed edits and commits between multiplayer peers.
//
// A peer's patch is untrusted input that will be applied to the owner's worktree,
// so it is validated here (paths, binary/symlink content, size) and only ever applied
// after an explicit owner approval. Commits are bound to the exact staged tree the
// owner reviewed, and stay local: nothing here pushes.
import { execa } from 'execa';
import parseDiff from 'parse-diff';

export const MAX_PATCH_RELAY = 20 * 1024;
export const MAX_PATCH_DIRECT = 256 * 1024;
const MAX_REVIEW_PATCH = 256 * 1024;

export class ChangeError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export type FileStat = { path: string; add: number; del: number; change: 'added' | 'deleted' | 'modified' };
export type ParsedDiff = ReturnType<typeof parseDiff>;

function safePath(path: string) {
  if (!path || path.length > 400 || path.includes('\0') || path.includes('\\') || path.startsWith('/')) return false;
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..' && segment.toLowerCase() !== '.git');
}

/** Validate a unified diff and describe it. Throws ChangeError for anything unsafe. */
export function inspectPatch(patch: string, maxBytes: number) {
  if (Buffer.byteLength(patch) > maxBytes) {
    throw new ChangeError(413, `The patch is ${Math.ceil(Buffer.byteLength(patch) / 1024)} KB; the limit on this connection is ${Math.floor(maxBytes / 1024)} KB.`);
  }
  if (/^(GIT binary patch|Binary files )/m.test(patch)) throw new ChangeError(400, 'Binary changes can’t be proposed.');
  if (/^(new file mode|new mode|old mode|deleted file mode) 120000/m.test(patch)) throw new ChangeError(400, 'Symlink changes can’t be proposed.');
  if (/^(copy from|copy to|rename from|rename to) /m.test(patch)) throw new ChangeError(400, 'Renames and copies can’t be proposed; send them as add + delete.');
  const diff = parseDiff(patch);
  if (!diff.length) throw new ChangeError(400, 'The proposal contains no file changes.');
  const files: FileStat[] = diff.map((file) => {
    const paths = [file.from, file.to].filter((path): path is string => !!path && path !== '/dev/null');
    if (!paths.length || !paths.every(safePath)) throw new ChangeError(400, 'The patch touches a path outside the repository or inside .git.');
    return {
      path: file.to && file.to !== '/dev/null' ? file.to : file.from ?? '',
      add: file.additions,
      del: file.deletions,
      change: file.new ? 'added' : file.deleted ? 'deleted' : 'modified',
    };
  });
  return { files, diff };
}

function gitError(error: unknown) {
  const stderr = typeof error === 'object' && error && 'stderr' in error ? String((error as { stderr: unknown }).stderr) : String(error);
  return stderr.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().split('\n').slice(0, 6).join('\n').slice(0, 600) || 'git failed';
}

export async function ensureBranch(worktree: string, branch: string) {
  const { stdout } = await execa('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: worktree }).catch(() => ({ stdout: '' }));
  if (stdout !== branch) throw new ChangeError(409, `Your worktree is no longer on ${branch}. Reconnect from the intended session.`);
}

export async function changedFiles(worktree: string): Promise<FileStat[]> {
  const { stdout } = await execa('git', ['diff', 'HEAD', '--numstat', '--no-renames', '--no-color'], { cwd: worktree });
  return stdout.split('\n').filter(Boolean).map((line) => {
    const [add, del, ...rest] = line.split('\t');
    return { path: rest.join('\t'), add: Number(add) || 0, del: Number(del) || 0, change: 'modified' as const };
  });
}

/** The owner's own tracked changes (staged + unstaged vs HEAD), optionally limited to some files. */
export async function worktreePatch(worktree: string, files: string[] = []) {
  if (!files.every(safePath)) throw new ChangeError(400, 'Invalid file path.');
  const { stdout } = await execa('git', ['diff', 'HEAD', '--no-color', '--no-ext-diff', '--no-renames', '--', ...files], { cwd: worktree, maxBuffer: 4 * 1024 * 1024 });
  if (!stdout.trim()) throw new ChangeError(400, 'There are no tracked changes to propose.');
  return `${stdout}\n`;
}

/** Check, then apply a patch to the worktree and index. Nothing is written if the check fails. */
export async function applyPatch(worktree: string, patch: string) {
  const args = ['apply', '--index', '--whitespace=nowarn', '--recount'];
  try {
    await execa('git', [...args, '--check', '-'], { cwd: worktree, input: patch });
  } catch (error) {
    throw new ChangeError(409, `The patch doesn’t apply cleanly to your worktree:\n${gitError(error)}`);
  }
  try {
    await execa('git', [...args, '-'], { cwd: worktree, input: patch });
  } catch (error) {
    throw new ChangeError(500, `git apply failed:\n${gitError(error)}`);
  }
}

/** What would be committed right now, identified by its tree id. */
export async function stagedReview(worktree: string) {
  const [{ stdout: tree }, { stdout: patch }] = await Promise.all([
    execa('git', ['write-tree'], { cwd: worktree }),
    execa('git', ['diff', '--cached', '--no-color', '--no-ext-diff', '--no-renames'], { cwd: worktree, maxBuffer: 8 * 1024 * 1024 }),
  ]);
  const truncated = Buffer.byteLength(patch) > MAX_REVIEW_PATCH;
  const diff = truncated ? [] : parseDiff(patch);
  const { stdout: numstat } = await execa('git', ['diff', '--cached', '--numstat', '--no-renames'], { cwd: worktree });
  const files = numstat.split('\n').filter(Boolean).map((line) => {
    const [add, del, ...rest] = line.split('\t');
    return { path: rest.join('\t'), add: Number(add) || 0, del: Number(del) || 0, change: 'modified' as const };
  });
  return { tree: tree.trim(), files, diff, truncated };
}

export function validateCommitMessage(message: string) {
  const text = message.replace(/\r\n?/g, '\n').trim();
  if (!text) throw new ChangeError(400, 'The commit message is empty.');
  if (Buffer.byteLength(text) > 4000) throw new ChangeError(400, 'The commit message is too long (4 KB max).');
  if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(text)) throw new ChangeError(400, 'The commit message contains control characters.');
  if (text.split('\n')[0].length > 200) throw new ChangeError(400, 'The commit subject is longer than 200 characters.');
  return text;
}

/** Commit exactly the reviewed staged tree. Stays local; pushing is up to the owner. */
export async function commitStaged(worktree: string, expectedTree: string, message: string, proposer: string) {
  const { tree, files } = await stagedReview(worktree);
  if (!files.length) throw new ChangeError(409, 'Nothing is staged to commit.');
  if (tree !== expectedTree) throw new ChangeError(409, 'The staged changes changed after you reviewed them. Review the commit again.');
  const by = proposer.replace(/[^\w .@-]/g, '').slice(0, 80) || 'teammate';
  try {
    await execa('git', ['commit', '-F', '-'], { cwd: worktree, input: `${validateCommitMessage(message)}\n\nProposed-by: ${by} (GitHanger multiplayer)\n` });
  } catch (error) {
    throw new ChangeError(500, `git commit failed:\n${gitError(error)}`);
  }
  const { stdout: sha } = await execa('git', ['rev-parse', 'HEAD'], { cwd: worktree });
  return sha.trim();
}
