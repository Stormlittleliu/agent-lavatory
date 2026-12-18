import { createHash } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ENV_NAME = 'LAVATORY_PROJECT';
const LEGACY_PROJECT_ENV_NAME = 'PROJECT_DOCS_PROJECT';
const NAMESPACE_PREFIX = 'codex-';
const NAMESPACE_HEX_LENGTH = 32;
const DEFAULT_DATA_DIR_NAME = '.mcp-agent-lavatory';
const LEGACY_DATA_DIR_NAME = '.project-docs-mcp';
const DB_FILE_NAME = 'docs.sqlite';

/**
 * Read a canonical environment value, falling back to a deprecated legacy
 * alias. Empty strings are treated as unset so existing launcher semantics are
 * preserved.
 *
 * @param {NodeJS.ProcessEnv | undefined} env
 * @param {string} name
 * @param {string} legacyName
 * @returns {string | undefined}
 */
export function preferredEnvValue(env, name, legacyName) {
  const value = env?.[name];
  if (typeof value === 'string' && value.length > 0) {
    return value;
  }
  const legacy = env?.[legacyName];
  if (typeof legacy === 'string' && legacy.length > 0) {
    return legacy;
  }
  return undefined;
}

/**
 * Resolve the default external data directory. The renamed directory is the
 * canonical location, but an existing legacy database continues to be used
 * until the new location has its own database.
 *
 * @param {{ home?: string, exists?: (path: string) => boolean }} [options]
 * @returns {string}
 */
export function resolveDefaultDataDir({ home = homedir(), exists = existsSync } = {}) {
  if (typeof home !== 'string' || home.length === 0 || !isAbsolute(home)) {
    throw new Error('Unable to determine an absolute home directory');
  }
  const preferred = join(home, DEFAULT_DATA_DIR_NAME);
  const legacy = join(home, LEGACY_DATA_DIR_NAME);
  if (!exists(join(preferred, DB_FILE_NAME)) && exists(join(legacy, DB_FILE_NAME))) {
    return legacy;
  }
  return preferred;
}

function findGitRoot(startDir) {
  let dir = startDir;
  for (;;) {
    const candidate = join(dir, '.git');
    let stat = null;
    try {
      stat = statSync(candidate);
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        throw error;
      }
      stat = null;
    }
    if (stat && (stat.isFile() || stat.isDirectory())) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

function namespacePath(projectRoot) {
  return process.platform === 'win32' ? projectRoot.toLowerCase() : projectRoot;
}

/**
 * Resolve the logical project namespace for a working directory.
 *
 * An explicit, non-empty LAVATORY_PROJECT (or legacy PROJECT_DOCS_PROJECT) is
 * returned unchanged. Otherwise the resolved cwd is walked upwards to the
 * nearest `.git` file or directory, falling back to the resolved cwd itself,
 * and hashed using the shared `codex-<32 hex>` namespace rule. The path is
 * lowercased before hashing on win32 only; other platforms preserve its case.
 *
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [options]
 * @returns {string}
 */
export function resolveProject({ cwd = process.cwd(), env = process.env } = {}) {
  const explicit = preferredEnvValue(env, PROJECT_ENV_NAME, LEGACY_PROJECT_ENV_NAME);
  if (explicit !== undefined) {
    return explicit;
  }

  const startDir = realpathSync.native(cwd);
  const projectRoot = findGitRoot(startDir) ?? startDir;
  return (
    NAMESPACE_PREFIX +
    createHash('sha256')
      .update(namespacePath(projectRoot), 'utf8')
      .digest('hex')
      .slice(0, NAMESPACE_HEX_LENGTH)
  );
}

/**
 * Resolve a logical project namespace from an MCP workspace root `file://` URI.
 *
 * Accepts a string `file://` URI (case-insensitive `file:` scheme), verifies
 * that the target path exists and is a directory, and delegates to
 * `resolveProject({ cwd: dir, env })`. Returns `null` on malformed URIs,
 * unsupported schemes, missing paths, or non-directory targets without throwing.
 *
 * @param {string} uri
 * @param {{ env?: NodeJS.ProcessEnv }} [options]
 * @returns {string | null}
 */
export function resolveProjectFromRootUri(uri, { env = {} } = {}) {
  if (typeof uri !== 'string' || !/^file:\/\//i.test(uri)) {
    return null;
  }
  try {
    const dir = fileURLToPath(new URL(uri));
    if (!statSync(dir).isDirectory()) {
      return null;
    }
    return resolveProject({ cwd: dir, env });
  } catch {
    return null;
  }
}
