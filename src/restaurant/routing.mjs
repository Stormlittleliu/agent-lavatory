import { lstatSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveLocalProject } from '../core/local-project.mjs';
import { findProjectRoot } from '../mcp/roots.mjs';
import { inspectPublicObject } from './public-object.mjs';

/**
 * Public (published) error codes. They are safe to expose: they never include
 * private document content or private project identifiers.
 */
export const PUBLIC_ERROR_CODES = Object.freeze([
  'PUBLIC_MANIFEST_INVALID',
  'PUBLIC_FORMAT_UNSUPPORTED',
  'PUBLIC_PATH_INVALID',
  'PUBLIC_SYMLINK_REJECTED',
  'PUBLIC_SIZE_EXCEEDED',
  'PUBLIC_DUPLICATE_KEY',
  'PUBLIC_FILE_MISSING',
  'PUBLIC_NOT_FOUND',
  'PUBLIC_NOT_PUBLISHED',
]);

const PUBLIC_ERROR_CODE_SET = new Set(PUBLIC_ERROR_CODES);

function safePublicCode(error) {
  if (error && typeof error === 'object' && typeof error.code === 'string' && PUBLIC_ERROR_CODE_SET.has(error.code)) {
    return error.code;
  }
  return null;
}

function privateEnvView(env) {
  const source = env ?? {};
  if (source.LAVATORY_PROJECT_SOURCE !== 'cwd') return source;
  const view = { ...source };
  delete view.LAVATORY_PROJECT;
  return view;
}

/**
 * Probe the private domain without opening the store, creating any file, or
 * reading any document. Only marker/project identity is resolved.
 *
 * @returns {{available:boolean,root?:string,project?:string,state:'ready'|'absent'|'invalid',code?:string}}
 */
function inspectPrivateAvailability({ cwd, env }) {
  let resolved;
  try {
    resolved = resolveLocalProject({ cwd, env: privateEnvView(env) });
  } catch (error) {
    const code =
      typeof error?.code === 'string' && error.code.startsWith('LAVATORY_') ? error.code : 'PRIVATE_UNAVAILABLE';
    return { available: false, state: 'invalid', code };
  }
  if (!resolved) {
    return { available: false, state: 'absent' };
  }
  return {
    available: true,
    root: resolved.root,
    project: resolved.project,
    state: 'ready',
  };
}

/**
 * Resolve the workspace whose `.restaurant` directory is the published root:
 * a valid local private binding wins, otherwise the git root of the real cwd,
 * otherwise the real cwd itself. Pure read-only path resolution.
 *
 * @returns {{ok:true,root:string,restaurantRoot:string}|{ok:false,code:string}}
 */
export function resolvePublishedDomain({ cwd = process.cwd(), env = process.env } = {}) {
  let workspaceRoot = null;
  try {
    const binding = resolveLocalProject({ cwd, env: privateEnvView(env) });
    if (binding && typeof binding.root === 'string') {
      workspaceRoot = binding.root;
    }
  } catch {
    // A broken/changed private binding must not make the public root unreadable.
  }
  if (workspaceRoot === null) {
    try {
      const realCwd = realpathSync.native(resolve(cwd));
      workspaceRoot = findProjectRoot(realCwd) ?? realCwd;
    } catch {
      return { ok: false, code: 'PUBLIC_PATH_INVALID' };
    }
  }
  return { ok: true, root: workspaceRoot, restaurantRoot: join(workspaceRoot, '.restaurant') };
}

function normalizeMode(inspected) {
  if (typeof inspected.mode === 'string' && inspected.mode.length > 0) return inspected.mode;
  const format = typeof inspected.format === 'string' ? inspected.format.toLowerCase() : '';
  if (format.endsWith('-draft') || format === 'draft') return 'draft';
  if (format.startsWith('lavatory-public/')) return 'standard';
  return undefined;
}

/**
 * Probe the published domain. This only inspects `.restaurant` metadata; it
 * never opens/modifies the private store and never reads private documents.
 *
 * @returns {{available:boolean,root?:string,format?:string,mode?:string,project?:string,revision?:number|string,state:'ready'|'absent'|'invalid',warnings?:Array<{code:string,message:string}>,code?:string}}
 */
function inspectPublicAvailability({ cwd, env }) {
  const location = resolvePublishedDomain({ cwd, env });
  if (!location.ok) {
    return { available: false, state: 'invalid', code: location.code };
  }
  const { root } = location;

  let entry;
  try {
    entry = lstatSync(location.restaurantRoot);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      return { available: false, root, state: 'absent' };
    }
    return { available: false, root, state: 'invalid', code: 'PUBLIC_PATH_INVALID' };
  }

  let inspected;
  try {
    // The public-object contract takes the restaurant directory itself
    // (the directory that directly contains manifest.json).
    inspected = inspectPublicObject({ root: location.restaurantRoot });
  } catch (error) {
    const code = safePublicCode(error) ?? 'PUBLIC_MANIFEST_INVALID';
    return { available: false, root, state: 'invalid', code };
  }
  if (!inspected || typeof inspected !== 'object' || inspected.ok === false) {
    const code = safePublicCode(inspected) ?? 'PUBLIC_MANIFEST_INVALID';
    return { available: false, root, state: 'invalid', code };
  }
  if (!entry.isDirectory() || entry.isSymbolicLink()) {
    return { available: false, root, state: 'invalid', code: 'PUBLIC_PATH_INVALID' };
  }

  const result = { available: true, root, state: 'ready' };
  if (typeof inspected.format === 'string' && inspected.format.length > 0) {
    result.format = inspected.format;
  }
  const mode = normalizeMode(inspected);
  if (mode !== undefined) result.mode = mode;
  if (typeof inspected.project === 'string' && inspected.project.length > 0) {
    result.project = inspected.project;
  }
  if (inspected.revision !== undefined && inspected.revision !== null) {
    result.revision = inspected.revision;
  }
  if (Array.isArray(inspected.warnings)) {
    result.warnings = inspected.warnings.slice();
  }
  return result;
}

/**
 * Pure, read-only identity/availability probe for both document domains.
 * It never calls openStore, never creates a store/directory, and never reads
 * private documents or public document bodies. Unreadable/corrupt markers are
 * classified as `invalid` with only safe codes (no private paths/content).
 *
 * @param {{cwd?:string,env?:Record<string,string|undefined>}} [options]
 * @returns {{ok:true,default_domain:'private',availability:'private-only'|'published-only'|'both'|'none'|'invalid',private:object,public:object}}
 */
export function inspectDomainAvailability({ cwd = process.cwd(), env = process.env } = {}) {
  const privateInfo = inspectPrivateAvailability({ cwd, env });
  const publicInfo = inspectPublicAvailability({ cwd, env });

  let availability;
  if (privateInfo.state === 'invalid' || publicInfo.state === 'invalid') {
    availability = 'invalid';
  } else if (privateInfo.state === 'ready' && publicInfo.state === 'ready') {
    availability = 'both';
  } else if (privateInfo.state === 'ready') {
    availability = 'private-only';
  } else if (publicInfo.state === 'ready') {
    availability = 'published-only';
  } else {
    availability = 'none';
  }

  return {
    ok: true,
    default_domain: 'private',
    availability,
    private: privateInfo,
    public: publicInfo,
  };
}
