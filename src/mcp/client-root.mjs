import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_ROOTS_TIMEOUT_MS = 3000;

export function workspaceUnavailableError(message) {
  return { ok: false, code: 'WORKSPACE_UNAVAILABLE', message: String(message || 'Workspace root is unavailable.') };
}

export function isUncOrDevicePath(targetPath) {
  return typeof targetPath === 'string' && /^[\\/]{2}/.test(targetPath);
}

export function isAbsoluteLocalRootPath(targetPath) {
  if (typeof targetPath !== 'string' || !targetPath || targetPath.includes('\0')) return false;
  if (isUncOrDevicePath(targetPath) || !path.isAbsolute(targetPath)) return false;
  return process.platform === 'win32' ? /^[a-zA-Z]:[\\/]/.test(targetPath) : targetPath.startsWith('/');
}

export function parseClientRootUri(rawUri) {
  if (typeof rawUri !== 'string' || !rawUri || rawUri !== rawUri.trim() || rawUri.includes('\0')) {
    return workspaceUnavailableError('Client root URI is missing or invalid.');
  }
  if (!/^file:/i.test(rawUri)) {
    return workspaceUnavailableError('Unsupported client root URI protocol; only local file: URIs are allowed.');
  }
  if (!/^file:\/\/\//i.test(rawUri)) {
    return workspaceUnavailableError('Client root URI must be a local absolute file:/// URI.');
  }
  let parsed;
  try {
    parsed = new URL(rawUri);
  } catch {
    return workspaceUnavailableError('Client root URI is not a valid URL.');
  }
  if (parsed.protocol !== 'file:' || parsed.username || parsed.password || parsed.port) {
    return workspaceUnavailableError('Client root URI must be a local file: URI without credentials or port.');
  }
  if (parsed.hostname || parsed.host || parsed.search || parsed.hash) {
    return workspaceUnavailableError('Remote, UNC, query, or fragment client root URIs are forbidden.');
  }
  let localPath;
  try {
    localPath = fileURLToPath(parsed);
  } catch {
    return workspaceUnavailableError('Client root URI cannot be converted to a local filesystem path.');
  }
  if (!isAbsoluteLocalRootPath(localPath)) {
    return workspaceUnavailableError('Client root must be a local absolute filesystem path.');
  }
  return { ok: true, localPath: path.resolve(localPath) };
}

function callListRootsWithTimeout(sdkServer, timeoutMs) {
  const effectiveMs = Math.min(
    Math.max(1, Number.isFinite(timeoutMs) ? Math.floor(timeoutMs) : DEFAULT_ROOTS_TIMEOUT_MS),
    DEFAULT_ROOTS_TIMEOUT_MS,
  );
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const options = controller ? { signal: controller.signal, timeout: effectiveMs } : { timeout: effectiveMs };
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try { controller?.abort(); } catch { /* ignore */ }
      finish(workspaceUnavailableError(`Timed out after ${effectiveMs}ms waiting for client roots; reconnect or configure --workspace.`));
    }, effectiveMs);
    try {
      Promise.resolve(sdkServer.listRoots(undefined, options)).then(
        (response) => finish({ ok: true, response }),
        (err) => finish(workspaceUnavailableError(`Failed to request client roots: ${err instanceof Error ? err.message : String(err)}`)),
      );
    } catch (err) {
      finish(workspaceUnavailableError(`Failed to request client roots: ${err instanceof Error ? err.message : String(err)}`));
    }
  });
}

export function createClientRootResolver({ sdkServer, timeoutMs = DEFAULT_ROOTS_TIMEOUT_MS, validateAndPin } = {}) {
  let invalidated = false;
  let invalidatedReason = null;
  let pinned = null;
  let inFlight = null;

  const invalidatedError = () =>
    workspaceUnavailableError(invalidatedReason || 'Client workspace roots changed; reconnect this MCP instance.');

  async function discover() {
    if (!sdkServer || typeof sdkServer.listRoots !== 'function') {
      return workspaceUnavailableError('Client roots API is unavailable; reconnect or configure --workspace.');
    }
    if (typeof validateAndPin !== 'function') {
      return workspaceUnavailableError('Client root validator is unavailable.');
    }
    let capabilities;
    try {
      capabilities = typeof sdkServer.getClientCapabilities === 'function' ? sdkServer.getClientCapabilities() : undefined;
    } catch (err) {
      return workspaceUnavailableError(`Unable to inspect client capabilities: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!capabilities?.roots) {
      return workspaceUnavailableError('Client does not advertise MCP roots capability; configure --workspace.');
    }
    const listResult = await callListRootsWithTimeout(sdkServer, timeoutMs);
    if (invalidated) return invalidatedError();
    if (!listResult.ok) return listResult;
    const roots = listResult.response?.roots;
    if (!Array.isArray(roots) || roots.length !== 1) {
      return workspaceUnavailableError('Client must report exactly one local workspace root; open a single project folder or configure --workspace.');
    }
    const parsedUri = parseClientRootUri(roots[0]?.uri);
    if (!parsedUri.ok) return parsedUri;
    let nextPinned;
    try {
      nextPinned = validateAndPin(parsedUri.localPath);
    } catch (err) {
      return workspaceUnavailableError(err instanceof Error ? err.message : String(err));
    }
    if (invalidated) return invalidatedError();
    pinned = nextPinned;
    return { ok: true, workspace: nextPinned.realPath, pinned: nextPinned };
  }

  return {
    invalidate(reason = 'Client workspace roots changed; reconnect this MCP instance to bind the updated project.') {
      if (!pinned && !inFlight) return;
      invalidated = true;
      invalidatedReason = reason;
      pinned = null;
    },
    isInvalidated: () => invalidated,
    async resolve() {
      if (invalidated) return invalidatedError();
      if (pinned) return { ok: true, workspace: pinned.realPath, pinned };
      if (!inFlight) {
        const promise = discover()
          .catch((err) => workspaceUnavailableError(`Unexpected client root resolution error: ${err instanceof Error ? err.message : String(err)}`))
          .finally(() => { if (inFlight === promise) inFlight = null; });
        inFlight = promise;
      }
      const result = await inFlight;
      return invalidated ? invalidatedError() : result;
    },
  };
}
