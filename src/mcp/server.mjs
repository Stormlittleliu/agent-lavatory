#!/usr/bin/env node

import { appendFileSync, realpathSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { isAbsolute } from 'node:path';
import { openStore } from '../core/store.mjs';
import { patchDocument } from '../core/patch.mjs';
import { refreshHandoffView } from '../core/handoff-view.mjs';
import { preferredEnvValue, resolveDefaultDataDir } from '../core/project.mjs';
import { resolveLocalProject } from '../core/local-project.mjs';
import { computeFileAnchor } from '../core/freshness.mjs';
import { listDocsWithFreshness, readDocWithFreshness } from '../core/queries.mjs';
import { PACKAGE_VERSION } from '../core/version.mjs';
import { emitDiagnosticEvent } from '../core/diagnostics.mjs';
import { resolveEvidence } from '../history/history-evidence.mjs';
import { registerLavatoryPrompts } from './prompts-mcp.mjs';
import { buildServerInstructions, IDENTIFIER_PATTERN, registerDocumentTools } from './tools.mjs';
import { createRootsController, findProjectRoot, isInside, realpathAllowMissing } from './roots.mjs';

const DIAGNOSTIC_METHODS = new Set(['doc_save', 'doc_patch', 'doc_archive', 'doc_read', 'doc_list']);

const BUSINESS_ERROR_CODES = new Set([
  'NOT_FOUND',
  'ARCHIVED',
  'VERSION_CONFLICT',
  'INVALID_INPUT',
  'PROJECT_DENIED',
  'NO_MATCH',
  'AMBIGUOUS_MATCH',
  'NEGATIVE_UNANCHORED',
  'ANCHOR_PATH_INVALID',
]);
const HISTORY_ENABLED = process.env.LAVATORY_HISTORY === '1';
const SERVER_VERSION = PACKAGE_VERSION;

function failStartup(message) {
  console.error('mcp-agent-lavatory: ' + message);
  process.exit(1);
}

const localEnv = { ...process.env };
if (localEnv.LAVATORY_PROJECT_SOURCE === 'cwd') {
  delete localEnv.LAVATORY_PROJECT;
}
let localProject;
try {
  localProject = resolveLocalProject({ cwd: process.cwd(), env: localEnv });
} catch (error) {
  failStartup(
    error && typeof error.message === 'string' && error.message.length > 0
      ? error.message
      : 'unable to resolve local project.'
  );
}
const initialLocalBinding = localProject
  ? {
      root: localProject.root,
      project: localProject.project,
      dataDir: localProject.dataDir,
      explicitRoot:
        typeof process.env.LAVATORY_ROOT === 'string' && process.env.LAVATORY_ROOT.trim() !== '',
    }
  : null;
const allowDynamicRootsInitially = initialLocalBinding === null && process.env.LAVATORY_PROJECT_SOURCE === 'cwd';

let project;
if (initialLocalBinding) {
  project = initialLocalBinding.project;
} else {
  project = preferredEnvValue(process.env, 'LAVATORY_PROJECT', 'PROJECT_DOCS_PROJECT');
  if (typeof project !== 'string' || !IDENTIFIER_PATTERN.test(project)) {
    failStartup('LAVATORY_PROJECT is required and must match /^[a-z0-9][a-z0-9._-]{0,79}$/.');
  }
}

const configuredDataDir = preferredEnvValue(process.env, 'LAVATORY_HOME', 'PROJECT_DOCS_HOME');
let archiveDataDir;
if (configuredDataDir === undefined) {
  try {
    archiveDataDir = resolveDefaultDataDir();
  } catch {
    failStartup('unable to determine the default data directory.');
  }
} else if (!isAbsolute(configuredDataDir)) {
  failStartup('LAVATORY_HOME must be an absolute path when set.');
} else {
  archiveDataDir = configuredDataDir;
}
const initialDataDir = initialLocalBinding ? initialLocalBinding.dataDir : archiveDataDir;

let baseAllowedProjects;
if (initialLocalBinding) {
  baseAllowedProjects = [initialLocalBinding.project];
} else {
  baseAllowedProjects = [project];
  const configuredAllowlist = preferredEnvValue(process.env, 'LAVATORY_ALLOW_PROJECTS', 'PROJECT_DOCS_ALLOW_PROJECTS');
  if (configuredAllowlist !== undefined) {
    for (const entry of configuredAllowlist.split(',')) {
      const candidate = entry.trim();
      if (candidate === '') continue;
      if (!IDENTIFIER_PATTERN.test(candidate)) {
        failStartup(
          'LAVATORY_ALLOW_PROJECTS must be a comma-separated list of project IDs matching /^[a-z0-9][a-z0-9._-]{0,79}$/.'
        );
      }
      if (!baseAllowedProjects.includes(candidate)) {
        baseAllowedProjects.push(candidate);
      }
    }
  }
}
Object.freeze(baseAllowedProjects);

function configureTrace() {
  const configuredTrace = preferredEnvValue(process.env, 'LAVATORY_TRACE', 'PROJECT_DOCS_TRACE');
  if (configuredTrace === undefined) {
    return null;
  }
  if (!isAbsolute(configuredTrace) || !/\.jsonl$/i.test(configuredTrace)) {
    console.error(
      'mcp-agent-lavatory: LAVATORY_TRACE ignored; expected an absolute .jsonl path outside the project.'
    );
    return null;
  }
  let resolvedCwd;
  let resolvedTrace;
  let projectRoot = null;
  let localRoot = null;
  try {
    resolvedCwd = realpathSync.native(process.cwd());
    resolvedTrace = realpathAllowMissing(configuredTrace);
    projectRoot = findProjectRoot(resolvedCwd);
    if (projectRoot !== null) {
      projectRoot = realpathAllowMissing(projectRoot);
    }
    if (initialLocalBinding !== null) {
      localRoot = realpathAllowMissing(initialLocalBinding.root);
    }
  } catch {
    console.error(
      'mcp-agent-lavatory: LAVATORY_TRACE ignored; the trace file must be outside the project directory.'
    );
    return null;
  }
  if (
    isInside(resolvedCwd, resolvedTrace) ||
    (projectRoot !== null && isInside(projectRoot, resolvedTrace)) ||
    (localRoot !== null && isInside(localRoot, resolvedTrace))
  ) {
    console.error(
      'mcp-agent-lavatory: LAVATORY_TRACE ignored; the trace file must be outside the project directory.'
    );
    return null;
  }
  return resolvedTrace;
}

let tracePath = configureTrace();

function byteLengthOfJson(value) {
  try {
    const text = JSON.stringify(value ?? {});
    return typeof text === 'string' ? Buffer.byteLength(text, 'utf8') : 0;
  } catch {
    return 0;
  }
}

function recordTrace(tool, status, startedAt, inputBytes, outputBytes) {
  if (!tracePath) return;
  const elapsed = Number(process.hrtime.bigint() - startedAt) / 1e6;
  const entry = {
    timestamp: new Date().toISOString(),
    tool,
    status,
    duration_ms: Number(elapsed.toFixed(3)),
    input_bytes: inputBytes,
    output_bytes: outputBytes,
  };
  try {
    appendFileSync(tracePath, JSON.stringify(entry) + '\n', 'utf8');
  } catch {
    console.error('mcp-agent-lavatory: LAVATORY_TRACE write failed; continuing without trace output.');
  }
}

const stores = new Map();
let storesClosed = false;
let shuttingDown = false;

function closeStores() {
  if (storesClosed) return;
  storesClosed = true;
  for (const store of stores.values()) {
    try {
      if (store && typeof store.close === 'function') {
        store.close();
      }
    } catch {
      // Cleanup errors must never affect protocol output.
    }
  }
  stores.clear();
}

function shutdownStores() {
  shuttingDown = true;
  closeStores();
}

function getStore(projectId, activeDataDir) {
  const existing = stores.get(projectId);
  if (existing) {
    return existing;
  }
  const opened = openStore({ project: projectId, dataDir: activeDataDir });
  if (!opened || typeof opened !== 'object') {
    throw new Error('the document store could not be initialized.');
  }
  stores.set(projectId, opened);
  return opened;
}

try {
  getStore(project, initialDataDir);
} catch {
  failStartup('unable to initialize the document store.');
}

let historyModule = null;
if (HISTORY_ENABLED) {
  try {
    historyModule = await import('../history/history-mcp.mjs');
    if (!historyModule || typeof historyModule.registerHistoryTools !== 'function') {
      throw new Error('history module export missing');
    }
  } catch {
    failStartup('LAVATORY_HISTORY=1 but the history module could not be loaded.');
  }
}

function normalizeOutcome(outcome) {
  if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome)) {
    return { ok: false, code: 'INVALID_INPUT' };
  }
  if (outcome.ok === true) {
    return outcome;
  }
  const code = BUSINESS_ERROR_CODES.has(outcome.code) ? outcome.code : 'INVALID_INPUT';
  const failure = { ok: false, code };
  if (Number.isInteger(outcome.current_version)) {
    failure.current_version = outcome.current_version;
  }
  if (typeof outcome.message === 'string' && outcome.message.length > 0) {
    failure.message = outcome.message;
  }
  return failure;
}

function resolveAnchorsForSave(anchors, root) {
  if (!Array.isArray(anchors)) {
    return { ok: true, anchors };
  }
  const resolved = [];
  for (const anchor of anchors) {
    if (anchor && typeof anchor === 'object' && anchor.type === 'file' && anchor.sha256 === undefined) {
      if (root === null) {
        return {
          ok: false,
          code: 'INVALID_INPUT',
          message:
            'Cannot compute file anchor sha256 without a workspace root; provide sha256 explicitly or bind a project root.',
        };
      }
      try {
        resolved.push(computeFileAnchor(root, anchor.path));
      } catch (error) {
        if (error && error.code === 'ANCHOR_PATH_INVALID') {
          return {
            ok: false,
            code: 'ANCHOR_PATH_INVALID',
            message:
              typeof error.message === 'string' && error.message.length > 0
                ? error.message
                : `Invalid anchor file path: ${anchor.path}`,
          };
        }
        throw error;
      }
    } else {
      resolved.push(anchor);
    }
  }
  return { ok: true, anchors: resolved };
}

function toToolResult(payload) {
  const text = JSON.stringify(payload);
  return {
    content: [{ type: 'text', text }],
    structuredContent: payload,
    ...(payload.ok === false ? { isError: true } : {}),
  };
}

function hasDuplicateScopes(value) {
  return Array.isArray(value) && new Set(value).size !== value.length;
}

function buildPatchResult(outcome, args, selectedProject, store) {
  if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome) || outcome.ok !== true) {
    return toToolResult(normalizeOutcome(outcome));
  }
  const key =
    typeof outcome.key === 'string'
      ? outcome.key
      : outcome.doc && typeof outcome.doc.key === 'string'
        ? outcome.doc.key
        : args.key;
  let version = Number.isInteger(outcome.version)
    ? outcome.version
    : outcome.doc && Number.isInteger(outcome.doc.version)
      ? outcome.doc.version
      : undefined;
  if (!Number.isInteger(version)) {
    try {
      const current = store.doc_read({ key });
      if (current && current.ok === true && current.doc && Number.isInteger(current.doc.version)) {
        version = current.doc.version;
      }
    } catch {
      // Fall through to the structured failure below.
    }
  }
  if (!Number.isInteger(version)) {
    return toToolResult({ ok: false, code: 'INVALID_INPUT' });
  }
  const payload = { ok: true, key, version, project: selectedProject };
  const handoffView = maybeRefreshHandoff(selectedProject, store);
  if (handoffView !== null) {
    payload.handoff_view = handoffView;
  }
  return toToolResult(payload);
}

const server = new McpServer(
  { name: 'mcp-agent-lavatory', version: SERVER_VERSION },
  { instructions: buildServerInstructions(HISTORY_ENABLED) }
);

const roots = createRootsController({
  server,
  initialLocalBinding,
  initialProject: project,
  initialDataDir,
  baseAllowedProjects,
  allowDynamicRootsInitially,
  identifierPattern: IDENTIFIER_PATTERN,
  getStore,
  setStore: (projId, openedStore) => {
    stores.set(projId, openedStore);
  },
  closeStores,
  setStoresClosed: (value) => {
    storesClosed = value;
  },
  isShuttingDown: () => shuttingDown,
  disableTraceInsideRoot: (rootPath) => {
    if (tracePath !== null) {
      let insideLocalRoot = true;
      try {
        insideLocalRoot = isInside(realpathAllowMissing(rootPath), tracePath);
      } catch {
        insideLocalRoot = true;
      }
      if (insideLocalRoot) {
        console.error(
          'mcp-agent-lavatory: LAVATORY_TRACE ignored; the trace file must be outside the project directory.'
        );
        tracePath = null;
      }
    }
  },
});

function maybeRefreshHandoff(selectedProject, selectedStore) {
  if (!roots.isLocalBound()) {
    return null;
  }
  const r = refreshHandoffView({
    projectRoot: roots.resolveWorkspaceRoot(selectedProject),
    project: selectedProject,
    store: selectedStore,
    version: SERVER_VERSION,
  });
  return {
    path: r.path,
    refreshed: r.ok,
    ...(r.warning ? { warning: r.warning } : {}),
  };
}

function emitAllowlistDiagnostic(method, status, code, durationMs, dataDir) {
  try {
    if (!DIAGNOSTIC_METHODS.has(method)) return;
    if (!roots.isLocalBound()) return;
    emitDiagnosticEvent({
      dataDir,
      component: 'mcp',
      op: method,
      status,
      code,
      durationMs,
    });
  } catch {
    // Diagnostics must never affect protocol output or tool behavior.
  }
}

async function invoke(method, args) {
  await roots.waitForRoots();
  roots.markDynamicRootsSynced();
  const diagStart = Date.now();
  let currentDataDir = null;
  try {
    currentDataDir = roots.getDataDir();
  } catch {
    currentDataDir = null;
  }
  const startedAt = process.hrtime.bigint();
  const inputBytes = byteLengthOfJson(args);
  let result;
  try {
    const callArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    const selection = roots.selectProject(callArgs.project);
    if (!selection.ok) {
      const failure = normalizeOutcome(selection);
      if (typeof selection.message === 'string') {
        failure.message = selection.message;
      }
      result = toToolResult(failure);
    } else {
      const selectedProject = selection.project;
      if (method === 'doc_save' && hasDuplicateScopes(callArgs.scopes)) {
        result = toToolResult({ ok: false, code: 'INVALID_INPUT' });
      } else {
        const selectedStore = getStore(selectedProject, roots.getDataDir());
        const storeArgs = { ...callArgs };
        delete storeArgs.project;
        if (method === 'doc_patch') {
          const outcome = patchDocument(selectedStore, storeArgs);
          result = buildPatchResult(outcome, storeArgs, selectedProject, selectedStore);
        } else {
          let anchorError = null;
          if (method === 'doc_save' && storeArgs.anchors !== undefined) {
            const root = roots.resolveWorkspaceRoot(selectedProject);
            const resolvedAnchors = resolveAnchorsForSave(storeArgs.anchors, root);
            if (!resolvedAnchors.ok) {
              anchorError = normalizeOutcome(resolvedAnchors);
            } else {
              storeArgs.anchors = resolvedAnchors.anchors;
            }
          }
          if (anchorError) {
            result = toToolResult(anchorError);
          } else {
            let outcome;
            if (method === 'doc_list') {
              const root = roots.resolveWorkspaceRoot(selectedProject);
              outcome = normalizeOutcome(
                listDocsWithFreshness(selectedStore, storeArgs, { projectRoot: root }),
              );
            } else if (method === 'doc_read') {
              const root = roots.resolveWorkspaceRoot(selectedProject);
              outcome = normalizeOutcome(
                readDocWithFreshness(selectedStore, storeArgs, { projectRoot: root }),
              );
            } else {
              outcome = normalizeOutcome(selectedStore[method](storeArgs));
            }
            if (outcome.ok === true) {
              const successPayload = { ...outcome, project: selectedProject };
              if (method === 'doc_list') {
                successPayload.projects = roots.getAllowedProjects();
              }
              if (
                method === 'doc_read' &&
                HISTORY_ENABLED &&
                outcome.doc &&
                typeof outcome.doc.body === 'string'
              ) {
                const evidence = resolveEvidence(outcome.doc.body, {
                  dataDir: roots.getDataDir(),
                  project: selectedProject,
                });
                if (Array.isArray(evidence) && evidence.length > 0) {
                  successPayload.evidence = evidence;
                }
              }
              if (method === 'doc_save' || method === 'doc_archive') {
                const handoffView = maybeRefreshHandoff(selectedProject, selectedStore);
                if (handoffView !== null) {
                  successPayload.handoff_view = handoffView;
                }
              }
              result = toToolResult(successPayload);
            } else {
              result = toToolResult(outcome);
            }
          }
        }
      }
    }
  } catch {
    recordTrace(method, 'error', startedAt, inputBytes, 0);
    emitAllowlistDiagnostic(method, 'error', 'INTERNAL_ERROR', Date.now() - diagStart, currentDataDir);
    throw new Error('Unexpected internal error');
  }

  const outputText = result?.content?.[0]?.text;
  const outputBytes = typeof outputText === 'string' ? Buffer.byteLength(outputText, 'utf8') : 0;
  let status = 'error';
  let code = 'INTERNAL_ERROR';
  try {
    const payload = JSON.parse(outputText);
    if (payload && payload.ok === true) {
      status = 'ok';
      code = 'OK';
    } else if (payload && typeof payload.code === 'string' && payload.code.length > 0) {
      code = payload.code;
    }
  } catch {
    // Keep error status for malformed output.
  }
  recordTrace(method, status, startedAt, inputBytes, outputBytes);
  emitAllowlistDiagnostic(method, status, code, Date.now() - diagStart, currentDataDir);
  return result;
}

roots.attachRootHandlers();
registerLavatoryPrompts({ server, historyEnabled: HISTORY_ENABLED });
registerDocumentTools({ server, invoke });

if (historyModule) {
  const historyServer = {
    registerTool(name, config, cb) {
      return server.registerTool(name, config, async (args, extra) => {
        await roots.waitForRoots();
        roots.markDynamicRootsSynced();
        return cb(args, extra);
      });
    },
  };
  historyModule.registerHistoryTools({
    server: historyServer,
    dataDir: () => roots.getDataDir(),
    selectProject: roots.selectProject,
    toToolResult,
    recordTrace,
  });
}

if (server.server) {
  server.server.onclose = shutdownStores;
}
process.once('exit', shutdownStores);

try {
  await server.connect(new StdioServerTransport());
} catch {
  shutdownStores();
  failStartup('unable to start the stdio transport.');
}
