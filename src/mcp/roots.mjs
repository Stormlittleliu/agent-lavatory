import { existsSync, realpathSync } from 'node:fs';
import { RootsListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../core/store.mjs';
import { resolveProjectFromRootUri } from '../core/project.mjs';
import { resolveLocalProject } from '../core/local-project.mjs';

const ROOTS_WAIT_TIMEOUT_MS = 1500;

export function isInside(parent, candidate) {
  const rel = relative(parent, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
}

export function sameCanonicalPath(a, b) {
  if (process.platform === 'win32') {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

export function realpathAllowMissing(targetPath) {
  let current = resolve(targetPath);
  const missing = [];
  for (;;) {
    try {
      const real = realpathSync.native(current);
      return missing.length === 0 ? real : resolve(real, ...missing.reverse());
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
        throw error;
      }
      const parent = dirname(current);
      if (parent === current) {
        return resolve(targetPath);
      }
      missing.push(basename(current));
      current = parent;
    }
  }
}

export function findProjectRoot(startDir) {
  let current = startDir;
  for (;;) {
    if (existsSync(join(current, '.git'))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

export function pathFromFileRootUri(uri) {
  if (typeof uri !== 'string') {
    return null;
  }
  try {
    const url = new URL(uri);
    if (url.protocol !== 'file:') {
      return null;
    }
    return fileURLToPath(url);
  } catch {
    return null;
  }
}

function inspectLocalRootCandidates(rawRoots) {
  if (!Array.isArray(rawRoots) || rawRoots.length === 0) {
    return { kind: 'none' };
  }
  const detectEnv = { ...process.env };
  delete detectEnv.LAVATORY_ROOT;
  delete detectEnv.LAVATORY_PROJECT;
  delete detectEnv.PROJECT_DOCS_PROJECT;
  delete detectEnv.LAVATORY_PROJECT_SOURCE;

  let singleLocal = null;
  for (const root of rawRoots) {
    if (!root || typeof root.uri !== 'string') continue;
    const targetPath = pathFromFileRootUri(root.uri);
    if (targetPath === null || !existsSync(targetPath)) continue;
    let resolved;
    try {
      resolved = resolveLocalProject({ cwd: targetPath, env: detectEnv });
    } catch {
      return { kind: 'corrupt_or_local' };
    }
    if (resolved !== null) {
      if (rawRoots.length !== 1) {
        return { kind: 'corrupt_or_local' };
      }
      singleLocal = resolved;
    }
  }
  if (singleLocal !== null) {
    return { kind: 'local', found: singleLocal };
  }
  return { kind: 'none' };
}

async function waitForPromiseWithTimeout(pending, timeoutMs) {
  return await new Promise((resolveWait) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolveWait({ settled: false });
      }
    }, timeoutMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    Promise.resolve(pending).then(
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolveWait({ settled: true });
        }
      },
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolveWait({ settled: true });
        }
      }
    );
  });
}

export function createRootsController({
  server,
  initialLocalBinding,
  initialProject,
  initialDataDir,
  baseAllowedProjects,
  allowDynamicRootsInitially,
  identifierPattern,
  getStore,
  setStore,
  closeStores,
  setStoresClosed,
  isShuttingDown,
  disableTraceInsideRoot,
}) {
  let localBinding = initialLocalBinding;
  let allowDynamicRoots = allowDynamicRootsInitially;
  let dataDir = initialDataDir;
  let defaultProject = localBinding ? localBinding.project : initialProject;
  let currentAllowedProjects = [...baseAllowedProjects];
  const dynamicProjectRoots = new Map();
  let initialRootsSynced = false;
  let oldModeLocalRootDenied = false;
  let oldModeLocalDeniedMessage = null;
  let localRootAccessDenied = false;
  let localRootsDenialMessage = null;

  if (allowDynamicRoots) {
    try {
      const realCwd = realpathSync.native(process.cwd());
      dynamicProjectRoots.set(initialProject, findProjectRoot(realCwd) ?? realCwd);
    } catch {
      // Leave unmapped if process.cwd() cannot be resolved.
    }
  }

  function resolveWorkspaceRoot(selectedProject) {
    if (localBinding) {
      return localBinding.root;
    }
    if (allowDynamicRoots) {
      return dynamicProjectRoots.get(selectedProject) ?? null;
    }
    return null;
  }

  function localBindingStillValid() {
    if (!localBinding) {
      return false;
    }
    try {
      const current = resolveLocalProject({
        cwd: localBinding.root,
        env: { LAVATORY_ROOT: localBinding.root },
      });
      return (
        current !== null &&
        typeof current === 'object' &&
        sameCanonicalPath(current.root, localBinding.root) &&
        current.project === localBinding.project &&
        sameCanonicalPath(current.dataDir, localBinding.dataDir)
      );
    } catch {
      return false;
    }
  }

  function selectProject(requestedProject) {
    if (localBinding) {
      if (!localBindingStillValid()) {
        return {
          ok: false,
          code: 'PROJECT_DENIED',
          message:
            'The bound local project root or marker is no longer valid; restart with LAVATORY_ROOT set to the project root.',
        };
      }
      if (localRootAccessDenied) {
        return {
          ok: false,
          code: 'PROJECT_DENIED',
          message:
            localRootsDenialMessage ||
            'Client roots no longer uniquely match the bound local project root; restore matching roots or restart with LAVATORY_ROOT.',
        };
      }
      if (requestedProject === undefined || requestedProject === localBinding.project) {
        return { ok: true, project: localBinding.project };
      }
      return { ok: false, code: 'PROJECT_DENIED' };
    }
    if (oldModeLocalRootDenied) {
      return {
        ok: false,
        code: 'PROJECT_DENIED',
        message:
          oldModeLocalDeniedMessage ||
          'Client roots point to a local project; restart with LAVATORY_ROOT set to that project root.',
      };
    }
    if (requestedProject === undefined) {
      return { ok: true, project: defaultProject };
    }
    if (typeof requestedProject === 'string' && currentAllowedProjects.includes(requestedProject)) {
      return { ok: true, project: requestedProject };
    }
    return { ok: false, code: 'PROJECT_DENIED' };
  }

  let rootsSyncSeq = 0;
  let rootsInitPromise = null;
  let localRootsSyncSeq = 0;
  let localRootsInitPromise = null;

  function rootPathMatchesLocalBinding(uri) {
    if (!localBinding) {
      return false;
    }
    const targetPath = pathFromFileRootUri(uri);
    if (targetPath === null) {
      return false;
    }
    try {
      return sameCanonicalPath(realpathSync.native(targetPath), localBinding.root);
    } catch {
      return false;
    }
  }

  async function syncLocalRoots() {
    if (!localBinding || localBinding.explicitRoot) return;
    if (!server.server?.getClientCapabilities?.()?.roots) return;
    const seq = ++localRootsSyncSeq;
    let result;
    try {
      result = await server.server.listRoots(undefined, { timeout: ROOTS_WAIT_TIMEOUT_MS });
    } catch {
      if (seq !== localRootsSyncSeq) return;
      localRootAccessDenied = true;
      localRootsDenialMessage =
        'Client roots could not be verified for the bound local project; restore roots matching the bound local root or restart with LAVATORY_ROOT.';
      return;
    }
    if (seq !== localRootsSyncSeq) return;
    const rawRoots = Array.isArray(result?.roots) ? result.roots : [];
    const matchingRoots = rawRoots.filter(
      (root) => root && typeof root.uri === 'string' && rootPathMatchesLocalBinding(root.uri)
    );
    const uniquelyMatched = rawRoots.length === 1 && matchingRoots.length === 1;
    localRootAccessDenied = !uniquelyMatched;
    localRootsDenialMessage = uniquelyMatched
      ? null
      : 'Client roots no longer uniquely match the bound local project root; restore matching roots or restart with LAVATORY_ROOT.';
  }

  function startLocalRootsSync() {
    if (!localBinding || localBinding.explicitRoot) return null;
    if (!server.server?.getClientCapabilities?.()?.roots) return null;
    const promise = syncLocalRoots().finally(() => {
      if (localRootsInitPromise === promise) {
        localRootsInitPromise = null;
      }
    });
    localRootsInitPromise = promise;
    return promise;
  }

  async function syncRoots() {
    if (!allowDynamicRoots) return;
    if (!server.server?.getClientCapabilities?.()?.roots) return;
    const seq = ++rootsSyncSeq;
    let result;
    try {
      result = await server.server.listRoots(undefined, { timeout: ROOTS_WAIT_TIMEOUT_MS });
    } catch {
      return;
    }
    if (seq !== rootsSyncSeq) {
      return;
    }
    const rawRoots = Array.isArray(result?.roots) ? result.roots : [];
    const inspection = inspectLocalRootCandidates(rawRoots);
    if (!initialRootsSynced && localBinding === null && inspection.kind === 'local') {
      let openedStore;
      try {
        openedStore = openStore({
          project: inspection.found.project,
          dataDir: inspection.found.dataDir,
        });
        if (!openedStore || typeof openedStore !== 'object') {
          throw new Error('the document store could not be initialized.');
        }
      } catch {
        initialRootsSynced = true;
        oldModeLocalRootDenied = true;
        oldModeLocalDeniedMessage =
          'Client roots point to an initialized local project or a corrupt local project marker; restart with LAVATORY_ROOT set to that project root.';
        return;
      }
      if (isShuttingDown()) {
        try {
          if (typeof openedStore.close === 'function') {
            openedStore.close();
          }
        } catch {
          // Ignore close failures during shutdown.
        }
        return;
      }
      closeStores();
      setStoresClosed(false);
      localBinding = {
        root: inspection.found.root,
        project: inspection.found.project,
        dataDir: inspection.found.dataDir,
        explicitRoot: false,
      };
      allowDynamicRoots = false;
      dataDir = inspection.found.dataDir;
      defaultProject = inspection.found.project;
      currentAllowedProjects = [inspection.found.project];
      oldModeLocalRootDenied = false;
      oldModeLocalDeniedMessage = null;
      localRootAccessDenied = false;
      localRootsDenialMessage = null;
      initialRootsSynced = true;
      disableTraceInsideRoot(inspection.found.root);
      setStore(inspection.found.project, openedStore);
      return;
    }
    if (
      inspection.kind === 'corrupt_or_local' ||
      (inspection.kind === 'local' && (initialRootsSynced || localBinding !== null))
    ) {
      initialRootsSynced = true;
      oldModeLocalRootDenied = true;
      oldModeLocalDeniedMessage =
        'Client roots point to an initialized local project or a corrupt local project marker; restart with LAVATORY_ROOT set to that project root.';
      return;
    }
    const resolvedRootProjects = [];
    const resolvedRootPaths = new Map();
    for (const root of rawRoots) {
      if (!root || typeof root.uri !== 'string') continue;
      const resolved = resolveProjectFromRootUri(root.uri);
      if (
        typeof resolved === 'string' &&
        identifierPattern.test(resolved) &&
        !resolvedRootProjects.includes(resolved)
      ) {
        resolvedRootProjects.push(resolved);
        const targetPath = pathFromFileRootUri(root.uri);
        if (targetPath !== null) {
          try {
            const realTarget = realpathSync.native(targetPath);
            resolvedRootPaths.set(resolved, findProjectRoot(realTarget) ?? realTarget);
          } catch {
            // Leave unmapped if root path cannot be resolved.
          }
        }
      }
    }
    if (resolvedRootProjects.length === 0) {
      return;
    }
    const nextDefault = resolvedRootProjects[0];
    const prevDefault = defaultProject;
    try {
      getStore(nextDefault, dataDir);
    } catch {
      defaultProject = prevDefault;
      return;
    }
    defaultProject = nextDefault;
    currentAllowedProjects = [
      ...resolvedRootProjects,
      ...baseAllowedProjects.filter((id) => !resolvedRootProjects.includes(id)),
    ];
    for (const [projId, rootPath] of resolvedRootPaths) {
      dynamicProjectRoots.set(projId, rootPath);
    }
    oldModeLocalRootDenied = false;
    oldModeLocalDeniedMessage = null;
    initialRootsSynced = true;
  }

  function startRootsSync() {
    if (!allowDynamicRoots) return null;
    const promise = syncRoots().finally(() => {
      if (rootsInitPromise === promise) {
        rootsInitPromise = null;
      }
    });
    rootsInitPromise = promise;
    return promise;
  }

  async function waitForRoots() {
    if (allowDynamicRoots) {
      const deadline = Date.now() + ROOTS_WAIT_TIMEOUT_MS;
      for (;;) {
        const pending = rootsInitPromise;
        if (!pending) break;
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await waitForPromiseWithTimeout(pending, remaining);
        if (rootsInitPromise === pending) {
          break;
        }
      }
    }
    if (localBinding && !localBinding.explicitRoot) {
      const deadline = Date.now() + ROOTS_WAIT_TIMEOUT_MS;
      for (;;) {
        const pending = localRootsInitPromise;
        if (!pending) return;
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          if (localRootsInitPromise === pending) {
            localRootAccessDenied = true;
            if (!localRootsDenialMessage) {
              localRootsDenialMessage =
                'Client roots could not be verified for the bound local project; restore roots matching the bound local root or restart with LAVATORY_ROOT.';
            }
          }
          return;
        }
        const { settled } = await waitForPromiseWithTimeout(pending, remaining);
        if (!settled) {
          if (localRootsInitPromise === pending) {
            localRootAccessDenied = true;
            if (!localRootsDenialMessage) {
              localRootsDenialMessage =
                'Client roots could not be verified for the bound local project; restore roots matching the bound local root or restart with LAVATORY_ROOT.';
            }
            return;
          }
          continue;
        }
        if (localRootsInitPromise === pending) {
          return;
        }
      }
    }
  }

  function attachRootHandlers() {
    const watchRoots = allowDynamicRoots || (localBinding !== null && !localBinding.explicitRoot);
    if (watchRoots && server.server) {
      server.server.oninitialized = () => {
        if (localBinding) {
          startLocalRootsSync();
        } else if (allowDynamicRoots) {
          startRootsSync();
        }
      };
      server.server.setNotificationHandler(RootsListChangedNotificationSchema, async () => {
        if (localBinding) {
          startLocalRootsSync();
        } else if (allowDynamicRoots) {
          startRootsSync();
        }
      });
    }
  }

  return {
    getDataDir: () => dataDir,
    getAllowedProjects: () => [...currentAllowedProjects],
    isLocalBound: () => localBinding !== null,
    markDynamicRootsSynced: () => {
      if (localBinding === null) {
        initialRootsSynced = true;
      }
    },
    resolveWorkspaceRoot,
    selectProject,
    waitForRoots,
    attachRootHandlers,
  };
}
