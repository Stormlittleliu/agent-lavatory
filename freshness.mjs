import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

const GIT_TIMEOUT_MS = 3000;
const SHA256_RE = /^[0-9a-f]{64}$/;
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/;

function anchorPathInvalid(message) {
  const error = new Error(`ANCHOR_PATH_INVALID: ${message}`);
  error.code = 'ANCHOR_PATH_INVALID';
  return error;
}

function hasForbiddenText(value) {
  if (value.includes('\u0000')) {
    return true;
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return true;
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function normalizePathForCompare(value) {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function isWithin(parent, child) {
  const p = normalizePathForCompare(parent);
  const c = normalizePathForCompare(child);
  const rel = path.relative(p, c);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

function isSamePath(a, b) {
  return normalizePathForCompare(a) === normalizePathForCompare(b);
}

/**
 * Validate and normalize a relative POSIX path for a file anchor.
 * Returns the normalized relative POSIX path, or null if invalid.
 *
 * @param {unknown} relPath
 * @returns {string | null}
 */
function normalizeRelPosixPath(relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0) {
    return null;
  }
  if (hasForbiddenText(relPath)) {
    return null;
  }
  if (relPath.includes('\\') || relPath.startsWith('/') || relPath.endsWith('/')) {
    return null;
  }
  if (WINDOWS_DRIVE_RE.test(relPath)) {
    return null;
  }
  if (relPath.split('/').includes('..')) {
    return null;
  }
  const normalized = path.posix.normalize(relPath);
  if (
    normalized.length === 0 ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.startsWith('/')
  ) {
    return null;
  }
  return normalized;
}

function resolveRootDir(root) {
  if (typeof root !== 'string' || root.length === 0) {
    return null;
  }
  try {
    const resolved = path.resolve(root);
    const realRoot = realpathSync.native(resolved);
    if (!statSync(realRoot).isDirectory()) {
      return null;
    }
    return realRoot;
  } catch {
    return null;
  }
}

function resolveTargetWithinRoot(realRoot, normPosixPath) {
  const segments = normPosixPath.split('/');
  let cur = realRoot;
  for (let i = 0; i < segments.length; i += 1) {
    cur = path.join(cur, segments[i]);
    let lstat;
    try {
      lstat = lstatSync(cur);
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
        return { status: 'missing' };
      }
      return { status: 'unreadable' };
    }
    if (lstat.isSymbolicLink()) {
      let realCur;
      try {
        realCur = realpathSync.native(cur);
      } catch (error) {
        if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
          try {
            const linkTarget = readlinkSync(cur);
            const resolvedLink = path.resolve(path.dirname(cur), linkTarget);
            if (!isWithin(realRoot, resolvedLink)) {
              return { status: 'escaped' };
            }
          } catch {
            return { status: 'unreadable' };
          }
          return { status: 'missing' };
        }
        return { status: 'unreadable' };
      }
      if (!isWithin(realRoot, realCur)) {
        return { status: 'escaped' };
      }
    }
  }

  let realTarget;
  try {
    realTarget = realpathSync.native(cur);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      return { status: 'missing' };
    }
    return { status: 'unreadable' };
  }
  if (!isWithin(realRoot, realTarget) || isSamePath(realRoot, realTarget)) {
    return { status: 'escaped' };
  }
  let stat;
  try {
    stat = statSync(realTarget);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      return { status: 'missing' };
    }
    return { status: 'unreadable' };
  }
  if (!stat.isFile()) {
    return { status: 'not_file' };
  }
  return { status: 'ok', realTarget };
}

function hashFileSha256(filePath) {
  const data = readFileSync(filePath);
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Compute a verified file anchor relative to `root`.
 *
 * @param {string} root
 * @param {string} relPath
 * @returns {{ type: 'file', path: string, sha256: string }}
 */
export function computeFileAnchor(root, relPath) {
  const realRoot = resolveRootDir(root);
  if (!realRoot) {
    throw anchorPathInvalid('Project root is missing or not a directory');
  }
  const normalized = normalizeRelPosixPath(relPath);
  if (!normalized) {
    throw anchorPathInvalid('Anchor path must be a relative POSIX path without .. or backslashes');
  }
  const target = resolveTargetWithinRoot(realRoot, normalized);
  if (target.status === 'escaped') {
    throw anchorPathInvalid(`Anchor path escapes project root: ${normalized}`);
  }
  if (target.status === 'missing') {
    throw anchorPathInvalid(`Anchored file does not exist: ${normalized}`);
  }
  if (target.status === 'not_file') {
    throw anchorPathInvalid(`Anchored path is not a regular file: ${normalized}`);
  }
  if (target.status !== 'ok') {
    throw anchorPathInvalid(`Anchored file is unreadable: ${normalized}`);
  }
  let sha256;
  try {
    sha256 = hashFileSha256(target.realTarget);
  } catch {
    throw anchorPathInvalid(`Unable to read anchored file: ${normalized}`);
  }
  return { type: 'file', path: normalized, sha256 };
}

function createGitRunner(git) {
  if (git === undefined) {
    return (args, cwd) =>
      execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        timeout: GIT_TIMEOUT_MS,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
  }
  if (typeof git === 'string') {
    if (git.length === 0) {
      return null;
    }
    return (args, cwd) =>
      execFileSync(git, args, {
        cwd,
        encoding: 'utf8',
        timeout: GIT_TIMEOUT_MS,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
  }
  if (typeof git === 'function') {
    return (args, cwd) => git(args, { cwd });
  }
  return null;
}

function runGitSafe(runner, args, cwd) {
  if (!runner) {
    return { kind: 'unavailable' };
  }
  try {
    const stdout = runner(args, cwd);
    return { kind: 'ok', stdout: typeof stdout === 'string' ? stdout : String(stdout ?? '') };
  } catch (error) {
    if (error && typeof error.status === 'number') {
      return { kind: 'exit', status: error.status };
    }
    return { kind: 'unavailable' };
  }
}

function evaluateFileAnchor(anchor, realRoot) {
  const rawRef = typeof anchor.path === 'string' ? anchor.path : '';
  const normalized = normalizeRelPosixPath(anchor.path);
  if (!normalized) {
    return { type: 'file', ref: rawRef, status: 'unknown', detail: 'invalid_path' };
  }
  if (typeof anchor.sha256 !== 'string' || !SHA256_RE.test(anchor.sha256)) {
    return { type: 'file', ref: normalized, status: 'unknown', detail: 'invalid_sha256' };
  }
  if (!realRoot) {
    return { type: 'file', ref: normalized, status: 'unknown', detail: 'no_root' };
  }

  const target = resolveTargetWithinRoot(realRoot, normalized);
  if (target.status === 'escaped') {
    return { type: 'file', ref: normalized, status: 'unknown', detail: 'path_escapes_root' };
  }
  if (target.status === 'missing') {
    return { type: 'file', ref: normalized, status: 'stale', detail: 'missing' };
  }
  if (target.status === 'not_file') {
    return { type: 'file', ref: normalized, status: 'unknown', detail: 'not_a_file' };
  }
  if (target.status !== 'ok') {
    return { type: 'file', ref: normalized, status: 'unknown', detail: 'unreadable' };
  }

  let actualSha256;
  try {
    actualSha256 = hashFileSha256(target.realTarget);
  } catch {
    return { type: 'file', ref: normalized, status: 'unknown', detail: 'unreadable' };
  }
  if (actualSha256 !== anchor.sha256) {
    return { type: 'file', ref: normalized, status: 'stale', detail: 'changed' };
  }
  return { type: 'file', ref: normalized, status: 'fresh' };
}

function evaluateCommitAnchor(anchor, realRoot, getGitRepoState, runner) {
  const ref = typeof anchor.sha === 'string' ? anchor.sha : '';
  if (!COMMIT_SHA_RE.test(ref)) {
    return { type: 'commit', ref, status: 'unknown', detail: 'invalid_sha' };
  }
  if (!realRoot) {
    return { type: 'commit', ref, status: 'unknown', detail: 'no_root' };
  }

  const repoState = getGitRepoState();
  if (repoState !== 'ok') {
    return { type: 'commit', ref, status: 'unknown', detail: repoState };
  }

  const verify = runGitSafe(runner, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], realRoot);
  if (verify.kind === 'unavailable') {
    return { type: 'commit', ref, status: 'unknown', detail: 'git_unavailable' };
  }
  if (verify.kind === 'exit') {
    return { type: 'commit', ref, status: 'stale', detail: 'unreachable' };
  }

  const ancestor = runGitSafe(runner, ['merge-base', '--is-ancestor', ref, 'HEAD'], realRoot);
  if (ancestor.kind === 'unavailable') {
    return { type: 'commit', ref, status: 'unknown', detail: 'git_unavailable' };
  }
  if (ancestor.kind === 'exit') {
    return { type: 'commit', ref, status: 'stale', detail: 'unreachable' };
  }

  const revList = runGitSafe(runner, ['rev-list', '--count', `${ref}..HEAD`], realRoot);
  if (revList.kind === 'unavailable') {
    return { type: 'commit', ref, status: 'unknown', detail: 'git_unavailable' };
  }
  if (revList.kind === 'exit') {
    return { type: 'commit', ref, status: 'unknown', detail: 'git_error' };
  }

  const count = Number.parseInt(revList.stdout.trim(), 10);
  if (!Number.isSafeInteger(count) || count < 0) {
    return { type: 'commit', ref, status: 'unknown', detail: 'git_error' };
  }
  return { type: 'commit', ref, status: 'fresh', detail: `commits_since:${count}` };
}

/**
 * Evaluate anchor freshness without throwing.
 *
 * @param {Array<object> | null | undefined} anchors
 * @param {{ root?: string | null, git?: string | ((args: string[], opts: { cwd: string }) => string) | null | false }} [options]
 * @returns {{ status: 'fresh' | 'stale' | 'unknown' | 'none', checks: Array<{ type: string, ref: string, status: string, detail?: string }> }}
 */
export function evaluateFreshness(anchors, options = {}) {
  try {
    if (!Array.isArray(anchors) || anchors.length === 0) {
      return { status: 'none', checks: [] };
    }

    const opts = options && typeof options === 'object' ? options : {};
    const realRoot = resolveRootDir(opts.root);
    const runner = createGitRunner(opts.git);

    let cachedRepoState = null;
    const getGitRepoState = () => {
      if (cachedRepoState !== null) {
        return cachedRepoState;
      }
      if (!runner) {
        cachedRepoState = 'git_unavailable';
        return cachedRepoState;
      }
      const probe = runGitSafe(runner, ['rev-parse', '--is-inside-work-tree'], realRoot);
      if (probe.kind === 'unavailable') {
        cachedRepoState = 'git_unavailable';
      } else if (probe.kind === 'exit' || probe.stdout.trim() !== 'true') {
        cachedRepoState = 'not_git_repo';
      } else {
        cachedRepoState = 'ok';
      }
      return cachedRepoState;
    };

    const checks = [];
    for (const anchor of anchors) {
      if (!anchor || typeof anchor !== 'object') {
        checks.push({ type: 'unknown', ref: '', status: 'unknown', detail: 'invalid_anchor' });
        continue;
      }
      if (anchor.type === 'file') {
        checks.push(evaluateFileAnchor(anchor, realRoot));
      } else if (anchor.type === 'commit') {
        checks.push(evaluateCommitAnchor(anchor, realRoot, getGitRepoState, runner));
      } else if (anchor.type === 'fact') {
        const ref = typeof anchor.text === 'string' ? anchor.text : '';
        checks.push({ type: 'fact', ref, status: 'unknown', detail: 'unverifiable' });
      } else {
        const type = typeof anchor.type === 'string' ? anchor.type : 'unknown';
        checks.push({ type, ref: '', status: 'unknown', detail: 'invalid_anchor' });
      }
    }

    let status = 'fresh';
    for (const check of checks) {
      if (check.status === 'stale') {
        status = 'stale';
        break;
      }
      if (check.status === 'unknown') {
        status = 'unknown';
      }
    }

    return { status, checks };
  } catch {
    return { status: 'unknown', checks: [] };
  }
}
