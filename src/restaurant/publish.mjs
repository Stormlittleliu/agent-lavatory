/**
 * Public "restaurant" publication pipeline.
 *
 * A restaurant is a directory containing a manifest.json in the public
 * `lavatory-public/1` format plus the documents referenced by that manifest.
 * This module only ever reads/writes:
 *   - the author-selected candidate tree (manifest + its referenced documents),
 *   - the explicit publication target and siblings of the target used for
 *     locking, staging, and backup.
 *
 * It never opens `.lavatory`, any database, Git objects, or project memory.
 * Every operation is synchronous. Preview never writes. Apply requires an
 * explicit SHA-256 approval digest that binds the canonical target path, the
 * current target tree (or its absence), and the complete candidate tree.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as publicObject from './public-object.mjs';
import { scanPublicCandidate, PRIVACY_SCAN_NOTE } from './privacy.mjs';

const { PUBLIC_FORMAT, PUBLIC_DRAFT_FORMAT, inspectPublicObject } = publicObject;
export const PUBLICATION_APPROVAL_BINDS = 'target-path+current-tree+candidate-tree';
export const PUBLICATION_APPROVAL_ALGORITHM = 'sha256';
const APPROVAL_DOMAIN = 'lavatory-public-publish-approval/1';
const PUBLIC_MANIFEST = 'manifest.json';

export class PublicationError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'PublicationError';
    this.code = code;
    this.ok = false;
    if (details !== undefined) this.details = details;
  }
}

function fail(code, message, details) {
  throw new PublicationError(code, message, details);
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) return 'null';
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function sortedFilesObject(fileMap) {
  const out = {};
  for (const key of [...fileMap.keys()].sort()) {
    out[key] = fileMap.get(key);
  }
  return out;
}

function lstatOrNull(target) {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

function resolveInputPath(input, cwd) {
  if (typeof input !== 'string' || input.trim().length === 0) {
    fail('PUBLIC_PATH_INVALID', 'A non-empty directory path is required.');
  }
  if (input.includes('\0')) fail('PUBLIC_PATH_INVALID', 'A directory path contains an invalid character.');
  return path.resolve(cwd ?? process.cwd(), input);
}

/**
 * Canonicalize an absolute path whose leaf may not exist yet and may not be a
 * symlink. Existing ancestors are resolved with realpath; the leaf itself is
 * intentionally NOT resolved so that a symlink at the target path is detected
 * (and rejected) instead of silently followed.
 */
function canonicalizeTargetPath(input, cwd) {
  const abs = resolveInputPath(input, cwd);
  const parent = path.dirname(abs);
  const base = path.basename(abs);
  if (!base || parent === abs) {
    fail('PUBLIC_TARGET_UNSAFE', 'The target path must name a directory below a parent directory.');
  }
  const missing = [];
  let cursor = parent;
  let found = null;
  for (;;) {
    let stat = null;
    try {
      stat = fs.lstatSync(cursor);
    } catch (error) {
      if (!error || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) {
        fail('PUBLIC_TARGET_UNSAFE', 'The target parent path cannot be resolved safely.');
      }
    }
    if (stat) {
      found = cursor;
      break;
    }
    const up = path.dirname(cursor);
    if (up === cursor) break;
    missing.push(path.basename(cursor));
    cursor = up;
  }
  if (!found) fail('PUBLIC_TARGET_UNSAFE', 'The target parent path cannot be resolved safely.');
  let realAncestor;
  try {
    const realStat = fs.statSync(found);
    if (!realStat.isDirectory()) {
      fail('PUBLIC_TARGET_UNSAFE', 'The target parent path is not a directory.');
    }
    realAncestor = fs.realpathSync.native(found);
  } catch (error) {
    if (error instanceof PublicationError) throw error;
    fail('PUBLIC_TARGET_UNSAFE', 'The target parent path cannot be resolved safely.');
  }
  let canonicalParent = realAncestor;
  for (const segment of missing.reverse()) {
    if (segment === '.' || segment === '..' || segment.includes('\0')) {
      fail('PUBLIC_TARGET_UNSAFE', 'The target path is not a safe directory path.');
    }
    canonicalParent = path.join(canonicalParent, segment);
  }
  const resolved = path.join(canonicalParent, base);
  // For an existing plain directory, resolve the leaf too so Windows 8.3
  // short names / case aliases converge on one target_root and one lock key.
  // Never resolve a symlink/junction leaf: it must be detected and rejected.
  try {
    const leafStat = fs.lstatSync(resolved);
    if (leafStat.isDirectory() && !leafStat.isSymbolicLink()) {
      return fs.realpathSync.native(resolved);
    }
  } catch {
    // Missing target (the normal new-publication case) keeps the parent-based
    // canonical path computed above.
  }
  return resolved;
}

function canonicalizeCandidatePath(input, cwd) {
  const abs = resolveInputPath(input, cwd);
  let real;
  try {
    real = fs.realpathSync.native(abs);
    const stat = fs.statSync(real);
    if (!stat.isDirectory()) {
      fail('PUBLIC_CANDIDATE_INVALID', 'Candidate root is not a directory.');
    }
  } catch (error) {
    if (error instanceof PublicationError) throw error;
    fail('PUBLIC_CANDIDATE_INVALID', 'Candidate root does not exist or is not a readable directory.');
  }
  return real;
}

function comparablePath(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function pathsOverlap(first, second) {
  const a = comparablePath(first);
  const b = comparablePath(second);
  const aToB = path.relative(a, b);
  const bToA = path.relative(b, a);
  const nested = (rel) => rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  return nested(aToB) || nested(bToA);
}

function assertNotOverlapping(canonicalTarget, canonicalCandidate) {
  if (pathsOverlap(canonicalTarget, canonicalCandidate)) {
    fail(
      'PUBLIC_PATHS_OVERLAP',
      'Candidate and target must be distinct, non-nested directories (neither may contain the other).',
    );
  }
}

function normalizeManifestPath(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return null;
  if (raw.includes('\0')) return null;
  if (raw.startsWith('/') || raw.startsWith('\\') || /^[A-Za-z]:/.test(raw)) return null;
  const parts = raw.split(/[\\/]+/);
  const out = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') return null;
    out.push(part);
  }
  if (out.length === 0) return null;
  return out.join('/');
}

function isPublishableDocumentPath(rel) {
  if (rel.toLowerCase() === PUBLIC_MANIFEST) return false;
  for (const segment of rel.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') return false;
    if (segment.toLowerCase() === '.git' || segment.toLowerCase() === '.lavatory') return false;
  }
  return true;
}

function treeKey(rel) {
  return process.platform === 'win32' ? rel.toLowerCase() : rel;
}

const SNAPSHOT_MESSAGES = {
  candidate: 'Candidate is not a valid standard public restaurant object.',
  target: 'Target exists but is not a valid, safe public restaurant object; refusing to overwrite it.',
};

/**
 * Read and strictly validate a candidate or target public object.
 * - candidate: requires standard format and returns documents with full bodies.
 * - target: requires a standard public object and an exact, symlink-free tree.
 */
function readSnapshot(root, role, { withBodies }) {
  const code = role === 'candidate' ? 'PUBLIC_CANDIDATE_INVALID' : 'PUBLIC_TARGET_UNSAFE';
  const genericMessage = SNAPSHOT_MESSAGES[role];
  try {
    if (typeof publicObject.capturePublicObjectSnapshot !== 'function') fail(code, genericMessage);
    let captured;
    try {
      captured = publicObject.capturePublicObjectSnapshot(root);
    } catch (error) {
      if (error instanceof PublicationError) throw error;
      if (error && error.code === 'PUBLIC_SIZE_EXCEEDED') {
        fail(
          'PUBLIC_SIZE_EXCEEDED',
          role === 'candidate'
            ? 'Candidate public object exceeds the public manifest/document size limits.'
            : 'Target public object exceeds the public manifest/document size limits.',
        );
      }
      fail(code, genericMessage, typeof error?.code === 'string' ? { cause_code: error.code } : undefined);
    }
    if (
      !captured ||
      captured.ok !== true ||
      !captured.inspection ||
      !captured.manifest ||
      !Array.isArray(captured.documents)
    ) {
      fail(code, genericMessage);
    }
    const inspected = captured.inspection;
    if (inspected.mode !== 'standard' || inspected.format !== PUBLIC_FORMAT) {
      if (role === 'candidate') {
        fail(
          'PUBLIC_CANDIDATE_INVALID',
          'Candidate must be a standard public restaurant object (lavatory-public/1). ' +
            'Draft or unknown formats are not publishable.',
        );
      }
      fail(code, genericMessage);
    }
    // Bind this baseline snapshot to the directory object itself, not just to
    // its bytes. The captured root is checked again (dev/ino and content)
    // after it has been moved aside for replacement.
    const capturedRoot = typeof captured.root === 'string' ? captured.root : root;
    let capturedRootStat;
    try {
      capturedRootStat = fs.lstatSync(capturedRoot);
    } catch {
      fail(code, genericMessage);
    }
    if (!capturedRootStat.isDirectory() || capturedRootStat.isSymbolicLink()) fail(code, genericMessage);

    // Everything below consumes ONLY the captured buffers/hash/metadata. No
    // filesystem read of the candidate or target root is performed again, so
    // the displayed text, privacy scan, approved hashes and staged bytes can
    // never come from different reads.
    const rawManifestBuffer = captured.manifest.bytes;
    if (
      !Buffer.isBuffer(rawManifestBuffer) ||
      captured.manifest.path !== PUBLIC_MANIFEST ||
      typeof captured.manifest.sha256 !== 'string' ||
      captured.manifest.sha256 !== sha256Hex(rawManifestBuffer)
    ) {
      fail(code, genericMessage);
    }
    let rawManifest;
    try {
      rawManifest = JSON.parse(rawManifestBuffer.toString('utf8'));
    } catch {
      fail(code, genericMessage);
    }
    if (!rawManifest || typeof rawManifest !== 'object' || Array.isArray(rawManifest)) fail(code, genericMessage);
    if (rawManifest.format !== PUBLIC_FORMAT) {
      if (role === 'candidate') {
        fail(
          'PUBLIC_CANDIDATE_INVALID',
          'Candidate must be a standard public restaurant object (lavatory-public/1). ' +
            'Draft or unknown formats are not publishable.',
        );
      }
      fail(code, genericMessage);
    }
    if (
      typeof rawManifest.project !== 'string' ||
      rawManifest.project.length === 0 ||
      !Number.isInteger(rawManifest.revision) ||
      rawManifest.revision < 1
    ) {
      fail(code, genericMessage);
    }
    if (inspected.project !== rawManifest.project || inspected.revision !== rawManifest.revision) {
      fail(code, genericMessage);
    }
    if (!Array.isArray(rawManifest.documents) || !Array.isArray(inspected.documents) || !Array.isArray(captured.documents)) {
      fail(code, genericMessage);
    }
    if (
      rawManifest.documents.length !== inspected.documents.length ||
      rawManifest.documents.length !== captured.documents.length
    ) {
      fail(code, genericMessage);
    }

    const rawByKey = new Map();
    const buffers = new Map();
    buffers.set(PUBLIC_MANIFEST, rawManifestBuffer);
    const usedRelKeys = new Set([treeKey(PUBLIC_MANIFEST)]);
    const documents = [];
    for (let index = 0; index < rawManifest.documents.length; index += 1) {
      const rawDoc = rawManifest.documents[index];
      const inspectDoc = inspected.documents[index];
      const snapDoc = captured.documents[index];
      if (!rawDoc || typeof rawDoc !== 'object' || Array.isArray(rawDoc)) fail(code, genericMessage);
      if (!inspectDoc || typeof inspectDoc !== 'object' || typeof inspectDoc.key !== 'string') fail(code, genericMessage);
      if (!snapDoc || typeof snapDoc !== 'object') fail(code, genericMessage);
      if (typeof rawDoc.key !== 'string' || rawDoc.key.length === 0 || typeof rawDoc.path !== 'string') {
        fail(code, genericMessage);
      }
      if (inspectDoc.key !== rawDoc.key || snapDoc.key !== rawDoc.key) fail(code, genericMessage);
      const rel = normalizeManifestPath(rawDoc.path);
      if (!rel || !isPublishableDocumentPath(rel)) fail(code, genericMessage);
      if (
        typeof inspectDoc.path !== 'string' ||
        normalizeManifestPath(inspectDoc.path) !== rel ||
        typeof snapDoc.path !== 'string' ||
        normalizeManifestPath(snapDoc.path) !== rel
      ) {
        fail(code, genericMessage);
      }
      if (rawByKey.has(rawDoc.key) || usedRelKeys.has(treeKey(rel))) fail(code, genericMessage);
      if (
        !Buffer.isBuffer(snapDoc.bytes) ||
        typeof snapDoc.sha256 !== 'string' ||
        snapDoc.sha256 !== sha256Hex(snapDoc.bytes) ||
        typeof snapDoc.body !== 'string'
      ) {
        fail(code, genericMessage);
      }
      // The body shown to the reviewer must decode from exactly the bytes we
      // hash and later stage.
      if (sha256Hex(Buffer.from(snapDoc.body, 'utf8')) !== snapDoc.sha256) fail(code, genericMessage);
      usedRelKeys.add(treeKey(rel));
      rawByKey.set(rawDoc.key, { rawDoc, rel });
      buffers.set(rel, snapDoc.bytes);
      if (withBodies) {
        documents.push({ ...inspectDoc, body: snapDoc.body });
      }
    }

    const files = sortedFilesObject(new Map([...buffers].map(([rel, buf]) => [rel, sha256Hex(buf)])));
    if (withBodies && documents.length !== rawManifest.documents.length) fail(code, genericMessage);
    return {
      root,
      role,
      project: rawManifest.project,
      revision: rawManifest.revision,
      format: PUBLIC_FORMAT,
      entrypoint: inspected.entrypoint ?? rawManifest.entrypoint,
      applies_to: inspected.applies_to ?? rawManifest.applies_to,
      official_tool: inspected.official_tool ?? null,
      documents: withBodies ? documents : undefined,
      rawByKey,
      inspection: inspected,
      manifest_sha256: sha256Hex(rawManifestBuffer),
      files,
      buffers,
      warnings: Array.isArray(inspected.warnings) ? inspected.warnings : [],
      needs_review: Boolean(inspected.needs_review),
      root_dev: capturedRootStat.dev,
      root_ino: capturedRootStat.ino,
    };
  } catch (error) {
    if (error instanceof PublicationError) throw error;
    fail(code, genericMessage, typeof error?.code === 'string' ? { cause_code: error.code } : undefined);
  }
}

function currentSummary(snapshot) {
  if (!snapshot) return null;
  return {
    project: snapshot.project,
    revision: snapshot.revision,
    manifest_sha256: snapshot.manifest_sha256,
    files: { ...snapshot.files },
  };
}

function candidateSummary(snapshot) {
  return {
    project: snapshot.project,
    revision: snapshot.revision,
    format: snapshot.format,
    manifest_sha256: snapshot.manifest_sha256,
    files: { ...snapshot.files },
  };
}

function buildApproval(canonicalTarget, current, candidateSummaryValue) {
  const payload = {
    domain: APPROVAL_DOMAIN,
    algorithm: PUBLICATION_APPROVAL_ALGORITHM,
    target_root: canonicalTarget,
    current: current === null ? { state: 'absent' } : { state: 'present', ...current },
    candidate: { state: 'present', ...candidateSummaryValue },
  };
  const digest = sha256Hex(Buffer.from(canonicalJson(payload), 'utf8'));
  return {
    sha256: digest,
    algorithm: PUBLICATION_APPROVAL_ALGORITHM,
    binds: PUBLICATION_APPROVAL_BINDS,
  };
}

function buildChanges(currentSnapshot, candidateSnapshot) {
  const currentDocs = currentSnapshot ? currentSnapshot.rawByKey : new Map();
  const candidateDocs = candidateSnapshot.rawByKey;
  const keys = [...new Set([...currentDocs.keys(), ...candidateDocs.keys()])].sort();
  const added = [];
  const removed = [];
  const changed = [];
  const unchanged = [];
  const compareKeys = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  for (const key of keys) {
    const before = currentDocs.get(key);
    const after = candidateDocs.get(key);
    if (!before) {
      added.push({ key, path: after.rel });
      continue;
    }
    if (!after) {
      removed.push({ key, path: before.rel });
      continue;
    }
    const samePath = before.rel === after.rel;
    const sameEntry = canonicalJson(before.rawDoc) === canonicalJson(after.rawDoc);
    const sameBody = currentSnapshot.files[before.rel] === candidateSnapshot.files[after.rel];
    if (samePath && sameEntry && sameBody) {
      unchanged.push({ key, path: after.rel });
    } else {
      const item = { key, path: after.rel };
      const reasons = [];
      if (!samePath) {
        item.previous_path = before.rel;
        reasons.push('path');
      }
      if (!sameEntry) reasons.push('metadata');
      if (!sameBody) reasons.push('body');
      item.reasons = reasons;
      changed.push(item);
    }
  }
  for (const list of [added, removed, changed, unchanged]) list.sort((a, b) => compareKeys(a.key, b.key));
  const manifestStatus = !currentSnapshot
    ? 'added'
    : currentSnapshot.manifest_sha256 === candidateSnapshot.manifest_sha256
      ? 'unchanged'
      : 'changed';
  const summary = {
    added: added.length,
    removed: removed.length,
    changed: changed.length,
    unchanged: unchanged.length,
    manifest: manifestStatus,
    has_changes:
      manifestStatus !== 'unchanged' ||
      added.length > 0 ||
      removed.length > 0 ||
      changed.length > 0,
  };
  return {
    added,
    removed,
    changed,
    unchanged,
    manifest: { path: PUBLIC_MANIFEST, status: manifestStatus },
    summary,
  };
}

function runPrivacyScan(canonicalCandidate, candidateSnapshot) {
  try {
    // Feed the scanner the SAME captured bodies and metadata that are hashed
    // and displayed. (The inspection object alone has no bodies, which would
    // make the scanner re-read the candidate from disk.)
    const inspectionForScan = {
      ...candidateSnapshot.inspection,
      documents: candidateSnapshot.documents,
    };
    const privacy = scanPublicCandidate({ root: canonicalCandidate, inspection: inspectionForScan });
    if (
      !privacy ||
      typeof privacy.ok !== 'boolean' ||
      !Array.isArray(privacy.findings) ||
      !Array.isArray(privacy.warnings)
    ) {
      throw new Error('invalid privacy result');
    }
    return privacy;
  } catch {
    // Fail closed. Never include the underlying message: it might contain
    // document content or other material that should not be echoed.
    return {
      ok: false,
      findings: [
        {
          severity: 'block',
          code: 'PRIVACY_SCAN_ERROR',
          message: 'The privacy scan could not complete; publication is blocked.',
        },
      ],
      warnings: [],
      note: PRIVACY_SCAN_NOTE,
    };
  }
}

/**
 * Build a preview from already-canonical paths. Returns internal buffers so
 * apply can write exactly the bytes that were inspected and hashed.
 */
function analyzePublication(canonicalTarget, canonicalCandidate) {
  const candidateSnapshot = readSnapshot(canonicalCandidate, 'candidate', { withBodies: true });

  const targetStat = lstatOrNull(canonicalTarget);
  if (targetStat !== null && (!targetStat.isDirectory() || targetStat.isSymbolicLink())) {
    fail('PUBLIC_TARGET_UNSAFE', 'The target exists but is not a plain directory; refusing to overwrite it.');
  }
  const parent = path.dirname(canonicalTarget);
  let parentStat = null;
  try {
    parentStat = fs.statSync(parent);
  } catch {
    parentStat = null;
  }
  if (!parentStat || !parentStat.isDirectory()) {
    fail(
      'PUBLIC_TARGET_UNSAFE',
      'The target parent directory does not exist or is not a directory; publication never creates parent directories.',
    );
  }

  const currentSnapshot = targetStat !== null ? readSnapshot(canonicalTarget, 'target', { withBodies: false }) : null;

  if (!currentSnapshot) {
    if (candidateSnapshot.revision !== 1) {
      fail(
        'PUBLIC_REVISION_CONFLICT',
        'A new target requires candidate revision 1; the candidate has revision ' +
          `${candidateSnapshot.revision}. Nothing was written.`,
      );
    }
  } else {
    if (candidateSnapshot.project !== currentSnapshot.project) {
      fail(
        'PUBLIC_IDENTITY_MISMATCH',
        'Candidate project does not match the existing target project; refusing to replace it. Nothing was written.',
      );
    }
    if (candidateSnapshot.revision !== currentSnapshot.revision + 1) {
      fail(
        'PUBLIC_REVISION_CONFLICT',
        'An existing target requires candidate revision = current revision + 1 ' +
          `(current ${currentSnapshot.revision}, candidate ${candidateSnapshot.revision}); nothing was written.`,
      );
    }
  }

  const current = currentSummary(currentSnapshot);
  const candidateSummaryValue = candidateSummary(candidateSnapshot);
  const candidateDocuments = candidateSnapshot.documents;
  const candidatePreview = {
    project: candidateSnapshot.project,
    revision: candidateSnapshot.revision,
    format: candidateSnapshot.format,
    entrypoint: candidateSnapshot.entrypoint,
    applies_to: candidateSnapshot.applies_to,
    official_tool: candidateSnapshot.official_tool,
    documents: candidateDocuments,
    manifest_sha256: candidateSnapshot.manifest_sha256,
    files: { ...candidateSnapshot.files },
    warnings: candidateSnapshot.warnings,
    needs_review: candidateSnapshot.needs_review,
  };
  const changes = buildChanges(currentSnapshot, candidateSnapshot);
  const privacy = runPrivacyScan(canonicalCandidate, candidateSnapshot);
  const approval = buildApproval(canonicalTarget, current, candidateSummaryValue);

  const preview = {
    ok: true,
    mode: 'preview',
    target_root: canonicalTarget,
    candidate_root: canonicalCandidate,
    current,
    candidate: candidatePreview,
    changes,
    privacy,
    approval,
  };
  return {
    preview,
    candidateBuffers: candidateSnapshot.buffers,
    targetExisted: currentSnapshot !== null,
    currentIdentity: currentSnapshot
      ? { dev: currentSnapshot.root_dev, ino: currentSnapshot.root_ino }
      : null,
  };
}

/**
 * Read-only preview of a publication.
 *
 * @param {{targetRoot: string, candidateRoot: string, cwd?: string}} options
 * @returns {object} complete deterministic preview including approval.sha256
 */
export function previewPublication({ targetRoot, candidateRoot, cwd } = {}) {
  const canonicalCandidate = canonicalizeCandidatePath(candidateRoot, cwd);
  const canonicalTarget = canonicalizeTargetPath(targetRoot, cwd);
  assertNotOverlapping(canonicalTarget, canonicalCandidate);
  return analyzePublication(canonicalTarget, canonicalCandidate).preview;
}

function makeStageDirectory(canonicalTarget) {
  const parent = path.dirname(canonicalTarget);
  const base = path.basename(canonicalTarget);
  let stageDir;
  let stageStat;
  try {
    stageDir = fs.mkdtempSync(path.join(parent, `.${base}.stage-`));
    stageStat = fs.lstatSync(stageDir);
  } catch {
    fail('PUBLIC_STAGE_FAILED', 'Could not create a staging directory next to the target; nothing was written.');
  }
  if (!stageStat.isDirectory() || stageStat.isSymbolicLink()) {
    fail('PUBLIC_STAGE_FAILED', 'The staging directory is not a plain directory; nothing was written.');
  }
  return { stageDir, stageStat };
}

function writeStagedFiles(stageDir, canonicalCandidate, candidateFiles, buffers) {
  const paths = Object.keys(candidateFiles).sort();
  for (const rel of paths) {
    const normalized = normalizeManifestPath(rel);
    const isManifest = rel === PUBLIC_MANIFEST;
    if (!normalized || normalized !== rel || (!isManifest && !isPublishableDocumentPath(rel))) {
      fail('PUBLIC_CANDIDATE_INVALID', 'Candidate contains an unsafe manifest file path.');
    }
    const buffer = buffers.get(rel);
    if (!buffer) fail('PUBLIC_PREVIEW_MISMATCH', 'Candidate content changed before it could be staged; nothing was written.');
    if (sha256Hex(buffer) !== candidateFiles[rel]) {
      fail('PUBLIC_PREVIEW_MISMATCH', 'Candidate content changed before it could be staged; nothing was written.');
    }
    const dest = path.join(stageDir, ...rel.split('/'));
    const parentDir = path.dirname(dest);
    try {
      fs.mkdirSync(parentDir, { recursive: true });
    } catch {
      fail('PUBLIC_STAGE_FAILED', 'Could not create a directory inside the staging area; the target was not changed.');
    }
    // Careful: the stage directory is fresh and private, yet every file is
    // still opened exclusively ('wx') so nothing can be overwritten.
    let fd;
    try {
      fd = fs.openSync(dest, 'wx', 0o644);
      fs.writeFileSync(fd, buffer);
    } catch {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
      fail('PUBLIC_STAGE_FAILED', 'Could not write a candidate file into the staging area; the target was not changed.');
    }
    try {
      fs.closeSync(fd);
    } catch {
      fail('PUBLIC_STAGE_FAILED', 'Could not finish writing the staging area; the target was not changed.');
    }
  }
}

function uniqueSiblingPath(canonicalTarget, infix) {
  const parent = path.dirname(canonicalTarget);
  const base = path.basename(canonicalTarget);
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const candidate = path.join(
      parent,
      `.${base}.${infix}-${process.pid}-${crypto.randomBytes(8).toString('hex')}`,
    );
    if (lstatOrNull(candidate) === null) return candidate;
  }
  fail('PUBLIC_STAGE_FAILED', 'Could not find an unused sibling path next to the target; nothing was written.');
}

function acquirePublicationLock(lockPath, canonicalTarget) {
  let fd;
  try {
    fd = fs.openSync(lockPath, 'wx', 0o600);
  } catch (error) {
    let existingObject = false;
    try {
      fs.lstatSync(lockPath);
      existingObject = true;
    } catch {
      existingObject = false;
    }
    if ((error && error.code === 'EEXIST') || existingObject) {
      fail(
        'PUBLIC_PUBLISH_BUSY',
        'Another publication to this target is already in progress, or a stale lock file is present. ' +
          `Nothing was written. Lock file: ${lockPath}. This tool never steals locks or deletes lock files ` +
          'based on age. Wait for any running publication to finish; only after manually confirming that no ' +
          'publication process is still using this target, inspect that lock file, remove only that single ' +
          'lock file, and retry.',
        {
          lock_path: lockPath,
          manual_recovery_steps: [
            'Wait for any running publication to this target to finish.',
            'Manually confirm that no lavatory restaurant publish process is still using this target.',
            `Inspect and manually remove only this lock file: ${lockPath}`,
            'Preview again if the target or candidate changed, then retry the apply command.',
          ],
        },
      );
    }
    fail(
      'PUBLIC_PUBLISH_LOCK_FAILED',
      `Could not create the adjacent publication lock at ${lockPath}; nothing was written.`,
      { lock_path: lockPath },
    );
  }
  let openedStat = null;
  let stat;
  try {
    openedStat = fs.fstatSync(fd);
    const token = crypto.randomBytes(16).toString('hex');
    fs.writeFileSync(
      fd,
      `${JSON.stringify({ pid: process.pid, token, target: canonicalTarget, created_at: new Date().toISOString() })}\n`,
    );
    stat = fs.fstatSync(fd);
  } catch (error) {
    let cleanupError = null;
    try {
      fs.closeSync(fd);
    } catch (closeError) {
      cleanupError = closeError;
    }
    try {
      // Remove only the filesystem object this call created; if anything
      // replaced it meanwhile (different dev/ino), leave the foreign object.
      const current = fs.lstatSync(lockPath);
      if (openedStat && current.dev === openedStat.dev && current.ino === openedStat.ino) {
        fs.unlinkSync(lockPath);
      }
    } catch (unlinkError) {
      if (unlinkError && unlinkError.code === 'ENOENT') {
        // The lock is already gone; nothing to clean up.
      } else if (!cleanupError) {
        cleanupError = unlinkError;
      }
    }
    const cleanupNote = cleanupError
      ? ` The partially created lock at ${lockPath} could not be removed automatically; confirm no publication is running, then manually inspect and remove only that lock file before retrying.`
      : '';
    const details = { lock_path: lockPath };
    if (cleanupError) {
      details.cleanup_failed = true;
      if (typeof cleanupError.code === 'string' && cleanupError.code.length > 0) {
        details.cleanup_code = cleanupError.code;
      }
    }
    if (error && typeof error.code === 'string' && error.code.length > 0) {
      details.cause_code = error.code;
    }
    fail(
      'PUBLIC_PUBLISH_LOCK_FAILED',
      `Could not initialize the adjacent publication lock at ${lockPath}; nothing was written.${cleanupNote}`,
      details,
    );
  }
  return { fd, lockPath, dev: stat.dev, ino: stat.ino };
}

/**
 * Release our lock only. If the filesystem object was replaced by someone
 * else (different dev/ino), leave it alone rather than deleting their lock.
 * Returns a structured result so a failed release can be surfaced instead of
 * being swallowed.
 */
function releasePublicationLock(lock, hooks) {
  if (!lock) return { released: true };
  let failure = null;
  try {
    fs.closeSync(lock.fd);
  } catch (error) {
    failure = error;
  }
  let foreignPreserved = false;
  try {
    const stat = fs.lstatSync(lock.lockPath);
    if (stat.isFile() && !stat.isSymbolicLink() && stat.dev === lock.dev && stat.ino === lock.ino) {
      runHook(hooks, 'beforeLockRelease', { lockPath: lock.lockPath, pid: process.pid });
      fs.unlinkSync(lock.lockPath);
    } else {
      foreignPreserved = true;
    }
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      // The lock is already gone.
    } else if (!failure) {
      failure = error;
    }
  }
  if (!failure) {
    return foreignPreserved
      ? { released: true, foreign_lock_preserved: true }
      : { released: true };
  }
  const causeCode =
    typeof failure?.code === 'string' && failure.code.length > 0 ? failure.code : undefined;
  return {
    released: false,
    code: 'PUBLIC_PUBLISH_LOCK_RELEASE_FAILED',
    message:
      `The adjacent publication lock at ${lock.lockPath} could not be released` +
      `${causeCode ? ` (${causeCode})` : ''}. Manually confirm that no publication process is ` +
      'still using this target, inspect that lock file, remove only that single lock file, and retry.',
    lock_path: lock.lockPath,
    ...(causeCode ? { cause_code: causeCode } : {}),
  };
}

function runHook(hooks, name, payload) {
  if (!hooks || typeof hooks !== 'object') return;
  const hook = hooks[name];
  if (typeof hook === 'function') hook(payload);
}

function verifyTreeFromSnapshot(root, expectedFiles, project, revision, code, message) {
  let captured;
  try {
    captured = publicObject.capturePublicObjectSnapshot(root);
  } catch {
    fail(code, message);
  }
  if (
    !captured ||
    captured.ok !== true ||
    !captured.inspection ||
    captured.inspection.mode !== 'standard' ||
    captured.inspection.format !== PUBLIC_FORMAT ||
    captured.inspection.project !== project ||
    captured.inspection.revision !== revision
  ) {
    fail(code, message);
  }
  const actual = {};
  try {
    actual[PUBLIC_MANIFEST] = captured.manifest.sha256;
    for (const doc of captured.documents) actual[doc.path] = doc.sha256;
  } catch {
    fail(code, message);
  }
  const actualSorted = sortedFilesObject(new Map(Object.entries(actual)));
  const expectedSorted = sortedFilesObject(new Map(Object.entries(expectedFiles)));
  if (canonicalJson(actualSorted) !== canonicalJson(expectedSorted)) fail(code, message);
  return captured;
}

/**
 * Create a process-private quarantine parent next to the target (same volume,
 * mode 0700) and keep a directory handle where the platform permits it.
 * Cleanup later moves our own directories INSIDE this parent before deleting
 * them, instead of racing another writer on a visible sibling name.
 */
function createPrivateQuarantine(canonicalTarget) {
  const parent = path.dirname(canonicalTarget);
  const base = path.basename(canonicalTarget);
  let dir;
  try {
    dir = fs.mkdtempSync(path.join(parent, `.${base}.quarantine-`));
    fs.chmodSync(dir, 0o700);
  } catch {
    return null;
  }
  let stat;
  try {
    stat = fs.lstatSync(dir);
  } catch {
    return null;
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) return null;
  let fd = null;
  try {
    fd = fs.openSync(dir, 'r');
  } catch {
    fd = null;
  }
  return { dir, parent, base, stat, fd, counter: 0 };
}

function closePrivateQuarantine(quarantine) {
  if (!quarantine) return { removed: true };
  if (quarantine.fd !== null) {
    try {
      fs.closeSync(quarantine.fd);
    } catch {
      // best-effort; rmdir below reports whether the private parent is gone
    }
    quarantine.fd = null;
  }
  try {
    fs.rmdirSync(quarantine.dir);
    return { removed: true };
  } catch {
    return { removed: false, dir: quarantine.dir };
  }
}

/**
 * Delete a directory only after moving it into our private quarantine parent
 * and confirming (inside that parent) that the moved object has the expected
 * device/inode. A foreign object is moved back if possible, never deleted.
 *
 * Returns { moved, owned, removed, restored, missing?, isolatedPath? }.
 */
function isolateAndRemoveOwnedDirectory(currentPath, expectedStat, quarantine) {
  if (!expectedStat) return { moved: false, owned: false, removed: false, restored: false };
  if (lstatOrNull(currentPath) === null) {
    return { moved: false, owned: false, removed: true, restored: false, missing: true };
  }
  if (!quarantine) return { moved: false, owned: false, removed: false, restored: false };
  let isolatedPath;
  try {
    // Entries live only inside the private 0700 quarantine parent, never
    // directly under a predictable sibling name that another process could
    // observe and swap before a second path check.
    for (let attempt = 0; attempt < 16 && !isolatedPath; attempt += 1) {
      quarantine.counter += 1;
      const entryName = `owned-${process.pid}-${quarantine.counter}-${crypto.randomBytes(4).toString('hex')}`;
      const candidate = path.join(quarantine.dir, entryName);
      if (lstatOrNull(candidate) === null) isolatedPath = candidate;
    }
    if (!isolatedPath) return { moved: false, owned: false, removed: false, restored: false };
    fs.renameSync(currentPath, isolatedPath);
  } catch {
    if (lstatOrNull(currentPath) === null) {
      return { moved: false, owned: false, removed: true, restored: false, missing: true };
    }
    return { moved: false, owned: false, removed: false, restored: false };
  }
  let stat;
  try {
    stat = fs.lstatSync(isolatedPath);
  } catch {
    return { moved: true, owned: false, removed: false, restored: false, isolatedPath };
  }
  const owned =
    stat.isDirectory() &&
    !stat.isSymbolicLink() &&
    stat.dev === expectedStat.dev &&
    stat.ino === expectedStat.ino;
  if (!owned) {
    let restored = false;
    try {
      if (lstatOrNull(currentPath) === null) {
        fs.renameSync(isolatedPath, currentPath);
        restored = true;
      }
    } catch {
      // The caller reports an incomplete rollback if restoration failed.
    }
    return { moved: true, owned: false, removed: false, restored, isolatedPath: restored ? undefined : isolatedPath };
  }
  try {
    fs.rmSync(isolatedPath, { recursive: true, force: true });
    return { moved: true, owned: true, removed: true, restored: false };
  } catch {
    return { moved: true, owned: true, removed: false, restored: false, isolatedPath };
  }
}

/**
 * Apply a previously previewed publication.
 *
 * Requires the explicit SHA-256 approval digest printed by previewPublication.
 * The digest is recomputed under an exclusive adjacent lock and must match;
 * any target/candidate change since the preview is rejected with zero writes
 * to the target. New and existing targets are installed by an atomic rename
 * of a staged sibling directory, with a backup-based rollback on any failure.
 *
 * `__testHooks` is an internal, non-CLI failure-injection seam used only by
 * unit tests (beforeSwap, afterBackup, afterSwap).
 */
export function applyPublication({ targetRoot, candidateRoot, confirmSha256, cwd, __testHooks } = {}) {
  if (typeof confirmSha256 !== 'string' || confirmSha256.length === 0) {
    fail('PUBLIC_CONFIRM_REQUIRED', '--apply requires an explicit --confirm-sha256 from the preview. Nothing was written.');
  }
  if (!/^[0-9a-fA-F]{64}$/.test(confirmSha256)) {
    fail('PUBLIC_CONFIRM_INVALID', '--confirm-sha256 must be exactly 64 hexadecimal characters. Nothing was written.');
  }
  const expectedDigest = confirmSha256.toLowerCase();
  const hooks = __testHooks && typeof __testHooks === 'object' ? __testHooks : {};

  const canonicalCandidate = canonicalizeCandidatePath(candidateRoot, cwd);
  const canonicalTarget = canonicalizeTargetPath(targetRoot, cwd);
  assertNotOverlapping(canonicalTarget, canonicalCandidate);
  const parent = path.dirname(canonicalTarget);
  let parentStat = null;
  try {
    parentStat = fs.statSync(parent);
  } catch {
    parentStat = null;
  }
  if (!parentStat || !parentStat.isDirectory()) {
    fail('PUBLIC_TARGET_UNSAFE', 'The target parent directory does not exist or is not a directory; nothing was written.');
  }

  const lockPath = path.join(parent, `${path.basename(canonicalTarget)}.publish.lock`);
  let lock = null;
  let result = null;
  try {
    lock = acquirePublicationLock(lockPath, canonicalTarget);

    // Recompute everything under the lock. No dates or environment-dependent
    // values enter the approval digest.
    const analysis = analyzePublication(canonicalTarget, canonicalCandidate);
    const { preview, candidateBuffers } = analysis;

    if (preview.approval.sha256 !== expectedDigest) {
      fail(
        'PUBLIC_PREVIEW_MISMATCH',
        'The confirmation digest does not match the current preview (target or candidate changed). Nothing was written.',
      );
    }
    if (!preview.privacy.ok) {
      const blocking = preview.privacy.findings
        .filter((finding) => finding && finding.severity === 'block')
        .map((finding) => finding.code);
      const codes = [...new Set(blocking)].join(', ') || 'PRIVACY_FINDINGS';
      fail(
        'PUBLIC_PRIVACY_BLOCKED',
        `The privacy scan blocked this publication (${codes}). Review the preview findings; sensitive values are not repeated here. Nothing was written.`,
      );
    }

    let stageDir = null;
    let backupPath = null;
    let movedOriginal = false;
    let installed = false;
    let stageStat = null;
    let originalTargetStat = null;
    let quarantine = null;
    const cleanupFailures = [];
    try {
      quarantine = createPrivateQuarantine(canonicalTarget);
      if (!quarantine) {
        fail(
          'PUBLIC_STAGE_FAILED',
          'Could not create a private cleanup directory next to the target; nothing was written.',
        );
      }
      const stageInfo = makeStageDirectory(canonicalTarget);
      stageDir = stageInfo.stageDir;
      stageStat = stageInfo.stageStat;
      writeStagedFiles(stageDir, canonicalCandidate, preview.candidate.files, candidateBuffers);

      // Independently re-verify the staged bytes and structure from one
      // captured snapshot of the staging directory.
      verifyTreeFromSnapshot(
        stageDir,
        preview.candidate.files,
        preview.candidate.project,
        preview.candidate.revision,
        'PUBLIC_STAGE_INVALID',
        'The staged copy failed verification; the target was not changed.',
      );

      // Re-check the target baseline immediately before touching it. Anything
      // that changed since the preview is a mismatch, never a silent overwrite.
      let currentNow = null;
      let currentIdentityNow = null;
      try {
        const statNow = lstatOrNull(canonicalTarget);
        if (statNow !== null) {
          const snapshotNow = readSnapshot(canonicalTarget, 'target', { withBodies: false });
          currentNow = currentSummary(snapshotNow);
          currentIdentityNow = { dev: snapshotNow.root_dev, ino: snapshotNow.root_ino };
        }
      } catch {
        fail(
          'PUBLIC_PREVIEW_MISMATCH',
          'The target changed after the preview was computed. Nothing was overwritten.',
        );
      }
      const identityStillMatches =
        currentNow === null
          ? analysis.currentIdentity === null
          : analysis.currentIdentity !== null &&
            currentIdentityNow !== null &&
            currentIdentityNow.dev === analysis.currentIdentity.dev &&
            currentIdentityNow.ino === analysis.currentIdentity.ino;
      if (canonicalJson(currentNow) !== canonicalJson(preview.current) || !identityStillMatches) {
        fail(
          'PUBLIC_PREVIEW_MISMATCH',
          'The target changed after the preview was computed. Nothing was overwritten.',
        );
      }

      runHook(hooks, 'beforeSwap', { targetRoot: canonicalTarget, stageDir, preview });

      if (analysis.targetExisted) {
        backupPath = uniqueSiblingPath(canonicalTarget, 'backup');
        try {
          originalTargetStat = fs.lstatSync(canonicalTarget);
          if (!originalTargetStat.isDirectory() || originalTargetStat.isSymbolicLink()) {
            fail('PUBLIC_PREVIEW_MISMATCH', 'The target changed after the preview was computed. Nothing was overwritten.');
          }
          if (
            originalTargetStat.dev !== analysis.currentIdentity.dev ||
            originalTargetStat.ino !== analysis.currentIdentity.ino
          ) {
            fail('PUBLIC_PREVIEW_MISMATCH', 'The target identity changed after the preview was computed. Nothing was overwritten.');
          }
          fs.renameSync(canonicalTarget, backupPath);
        } catch (error) {
          if (error instanceof PublicationError) throw error;
          fail('PUBLIC_APPLY_FAILED', 'Could not move the existing target aside for replacement; the original target is unchanged.');
        }
        let movedStat = null;
        try {
          movedStat = fs.lstatSync(backupPath);
        } catch {
          movedStat = null;
        }
        const movedIsTheInspectedTarget =
          movedStat !== null &&
          movedStat.isDirectory() &&
          !movedStat.isSymbolicLink() &&
          movedStat.dev === originalTargetStat.dev &&
          movedStat.ino === originalTargetStat.ino;
        if (!movedIsTheInspectedTarget) {
          // Whatever we moved is not the directory we inspected. Put it back
          // if possible and never delete it.
          let restored = false;
          try {
            if (lstatOrNull(canonicalTarget) === null) {
              fs.renameSync(backupPath, canonicalTarget);
              restored = true;
            }
          } catch {
            restored = false;
          }
          if (!restored) movedOriginal = true;
          else backupPath = null;
          fail('PUBLIC_APPLY_FAILED', 'The target identity changed while it was being moved aside; no replacement was installed.');
        }
        movedOriginal = true;
        // The pre-rename check can never close the race completely. Now that
        // the old target is atomically parked in our backup path, capture and
        // verify it again (content hashes AND root dev/ino) before installing
        // anything. If a concurrent writer slipped in between, the catch block
        // restores this exact backup directory to the target.
        try {
          const backupSnapshot = readSnapshot(backupPath, 'target', { withBodies: false });
          const backupIdentityMatches =
            backupSnapshot.root_dev === analysis.currentIdentity.dev &&
            backupSnapshot.root_ino === analysis.currentIdentity.ino;
          if (
            !backupIdentityMatches ||
            canonicalJson(currentSummary(backupSnapshot)) !== canonicalJson(preview.current)
          ) {
            fail(
              'PUBLIC_PREVIEW_MISMATCH',
              'The target changed after the preview was computed; the original target was restored and nothing was overwritten.',
            );
          }
        } catch (error) {
          if (error instanceof PublicationError && error.code === 'PUBLIC_PREVIEW_MISMATCH') throw error;
          fail(
            'PUBLIC_PREVIEW_MISMATCH',
            'The target changed after the preview was computed; the original target was restored and nothing was overwritten.',
          );
        }
      }
      runHook(hooks, 'afterBackup', { targetRoot: canonicalTarget, stageDir, backupPath, preview });

      // Never overwrite something that appeared at the target path.
      if (lstatOrNull(canonicalTarget) !== null) {
        fail('PUBLIC_PREVIEW_MISMATCH', 'The target path changed while applying. Nothing was overwritten.');
      }
      try {
        fs.renameSync(stageDir, canonicalTarget);
      } catch {
        fail('PUBLIC_APPLY_FAILED', 'Could not atomically install the staged public object.');
      }
      installed = true;
      stageDir = null;
      runHook(hooks, 'afterSwap', { targetRoot: canonicalTarget, backupPath, preview, stageStat });

      // Final verification of the installed tree against the approved hashes
      // uses one captured snapshot, never a second path read for hashing.
      verifyTreeFromSnapshot(
        canonicalTarget,
        preview.candidate.files,
        preview.candidate.project,
        preview.candidate.revision,
        'PUBLIC_APPLY_FAILED',
        'The installed target failed verification and was rolled back.',
      );

      // Re-verify the parked baseline immediately before deleting it. If a
      // concurrent edit reached the backup after installation, fail and let
      // the catch block roll the new target back and restore the baseline.
      if (backupPath) {
        let baselineStillMatches = false;
        try {
          const baselineAgain = readSnapshot(backupPath, 'target', { withBodies: false });
          baselineStillMatches =
            baselineAgain.root_dev === analysis.currentIdentity.dev &&
            baselineAgain.root_ino === analysis.currentIdentity.ino &&
            canonicalJson(currentSummary(baselineAgain)) === canonicalJson(preview.current);
        } catch {
          baselineStillMatches = false;
        }
        if (!baselineStillMatches) {
          fail(
            'PUBLIC_PREVIEW_MISMATCH',
            'The preserved target baseline changed before cleanup; the new target was rolled back.',
          );
        }
      }

      // Success. Remove the old backup only after moving it into our private
      // quarantine parent and confirming it is the directory we moved aside.
      let backupRemoved = false;
      if (backupPath) {
        const removed = isolateAndRemoveOwnedDirectory(backupPath, originalTargetStat, quarantine);
        if (removed.owned && removed.removed) {
          backupRemoved = true;
          backupPath = null;
        } else {
          cleanupFailures.push('PUBLIC_BACKUP_CLEANUP_FAILED');
          if (removed.isolatedPath) backupPath = removed.isolatedPath;
        }
      } else {
        backupRemoved = true;
      }

      const closedQuarantine = closePrivateQuarantine(quarantine);
      quarantine = null;
      if (!closedQuarantine.removed) cleanupFailures.push('PUBLIC_QUARANTINE_CLEANUP_FAILED');

      result = {
        ok: true,
        mode: 'applied',
        target_root: canonicalTarget,
        candidate_root: canonicalCandidate,
        project: preview.candidate.project,
        revision: preview.candidate.revision,
        manifest_sha256: preview.candidate.manifest_sha256,
        approval: preview.approval,
        files: { ...preview.candidate.files },
        previous: preview.current
          ? {
              project: preview.current.project,
              revision: preview.current.revision,
              manifest_sha256: preview.current.manifest_sha256,
            }
          : null,
        backup_removed: backupRemoved,
        warnings: cleanupFailures,
      };
    } catch (error) {
      // Roll back any target change before rethrowing.
      const rollbackProblems = [];
      if (installed) {
        const removedTarget = isolateAndRemoveOwnedDirectory(canonicalTarget, stageStat, quarantine);
        if (!removedTarget.owned) {
          if (!removedTarget.restored) rollbackProblems.push('PUBLIC_ROLLBACK_TARGET_NOT_OWNED');
        } else if (!removedTarget.removed) {
          rollbackProblems.push('PUBLIC_ROLLBACK_CLEANUP_FAILED');
        }
        installed = false;
      }
      if (movedOriginal && backupPath) {
        try {
          const backupStat = fs.lstatSync(backupPath);
          const backupIsOriginal =
            backupStat.isDirectory() &&
            !backupStat.isSymbolicLink() &&
            originalTargetStat !== null &&
            backupStat.dev === originalTargetStat.dev &&
            backupStat.ino === originalTargetStat.ino;
          if (!backupIsOriginal) {
            rollbackProblems.push('PUBLIC_ROLLBACK_BACKUP_NOT_OWNED');
          } else if (lstatOrNull(canonicalTarget) !== null) {
            rollbackProblems.push('PUBLIC_ROLLBACK_TARGET_OCCUPIED');
          } else {
            fs.renameSync(backupPath, canonicalTarget);
            backupPath = null;
            movedOriginal = false;
          }
        } catch {
          rollbackProblems.push('PUBLIC_ROLLBACK_RESTORE_FAILED');
        }
      }
      if (stageDir) {
        const removedStage = isolateAndRemoveOwnedDirectory(stageDir, stageStat, quarantine);
        if (!removedStage.removed && !removedStage.missing) rollbackProblems.push('PUBLIC_STAGE_CLEANUP_FAILED');
        stageDir = null;
      }
      if (quarantine) {
        const closedQuarantine = closePrivateQuarantine(quarantine);
        quarantine = null;
        if (!closedQuarantine.removed) rollbackProblems.push('PUBLIC_QUARANTINE_CLEANUP_FAILED');
      }
      if (rollbackProblems.length > 0) {
        const message =
          'Publication failed and rollback was incomplete (' +
          rollbackProblems.join(', ') +
          '). Inspect the target and any backup sibling before retrying.' +
          (backupPath ? ` Backup path: ${backupPath}` : '');
        if (error instanceof PublicationError) {
          throw new PublicationError(error.code, message, {
            ...(error.details && typeof error.details === 'object' ? error.details : {}),
            rollback_problems: rollbackProblems,
            backup_path: backupPath ?? undefined,
          });
        }
        throw new PublicationError('PUBLIC_APPLY_FAILED', message, {
          rollback_problems: rollbackProblems,
          backup_path: backupPath ?? undefined,
        });
      }
      throw error;
    }
  } catch (error) {
    const releaseResult = releasePublicationLock(lock, hooks);
    lock = null;
    if (!releaseResult.released) {
      const lockReleaseDetails = {
        code: releaseResult.code,
        message: releaseResult.message,
        lock_path: releaseResult.lock_path,
        ...(releaseResult.cause_code ? { cause_code: releaseResult.cause_code } : {}),
      };
      const suffix = ` Additionally, releasing the publication lock failed: ${releaseResult.message}`;
      if (error instanceof PublicationError) {
        const baseDetails =
          error.details && typeof error.details === 'object' ? { ...error.details } : {};
        throw new PublicationError(error.code, `${error.message}${suffix}`, {
          ...baseDetails,
          lock_release: lockReleaseDetails,
        });
      }
      if (error instanceof Error) {
        const wrapped = new Error(`${error.message}${suffix}`, { cause: error });
        if (typeof error.code === 'string' && error.code.length > 0) wrapped.code = error.code;
        wrapped.ok = false;
        wrapped.details = { lock_release: lockReleaseDetails };
        throw wrapped;
      }
      throw new PublicationError(
        error && typeof error.code === 'string' && error.code.length > 0
          ? error.code
          : 'PUBLIC_APPLY_FAILED',
        `${typeof error === 'string' ? error : 'Publication failed.'}${suffix}`,
        { lock_release: lockReleaseDetails },
      );
    }
    throw error;
  }
  const releaseResult = releasePublicationLock(lock, hooks);
  lock = null;
  if (!releaseResult.released) {
    result.lock_released = false;
    result.lock_release = {
      code: releaseResult.code,
      message:
        `${releaseResult.message} The publication itself completed; do not remove the lock while ` +
        'any other publication may still be running.',
      lock_path: releaseResult.lock_path,
    };
    result.warnings = [
      ...(Array.isArray(result.warnings) ? result.warnings : []),
      releaseResult.code,
    ];
  }
  return result;
}

function defaultProjectForRoot(canonicalRoot) {
  const base = path.basename(canonicalRoot);
  const fromName = base.startsWith('.') ? path.basename(path.dirname(canonicalRoot)) : base;
  const slug = String(fromName || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[^a-z0-9]+$/, '')
    .slice(0, 64);
  return slug || 'restaurant';
}

function singleLine(value, fallback, field) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string') fail('PUBLIC_INIT_INVALID', `${field} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length === 0) return fallback;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    fail('PUBLIC_INIT_INVALID', `${field} must be a single line without control characters.`);
  }
  if (trimmed.length > 500) fail('PUBLIC_INIT_INVALID', `${field} is too long (maximum 500 characters).`);
  return trimmed;
}

function initMenuBody({ project, title, summary }) {
  return [
    `# ${title}`,
    '',
    '> Status: unreviewed maintainer starter draft. This is not an approved or published knowledge base.',
    '',
    '## Overview',
    '',
    summary,
    '',
    '## About this public menu',
    '',
    `This directory is a maintainer-curated public menu for ${project}. ` +
      'The starter is intentionally generic; it makes no claim of review, approval, or completeness.',
    '',
    '## Maintainer checklist',
    '',
    '- Replace this starter text with material a maintainer has reviewed and chosen to publish.',
    '- Keep private project memory outside this directory.',
    '- Never copy credentials, tokens, private identifiers, or machine-specific paths here.',
    '- Review every document before publishing a new revision.',
    '',
  ].join('\n');
}

/**
 * Create a brand-new standard public object skeleton. The target must either
 * not exist or be an empty plain directory. Nothing is overwritten. Tests use
 * isolated temp directories; this function never touches Git.
 *
 * @param {{root?: string, cwd?: string, project?: string, version?: string,
 *          commit?: string, title?: string, summary?: string}} options
 */
export function initRestaurant({ root, cwd, project, version, commit, title, summary } = {}) {
  const baseCwd = cwd ?? process.cwd();
  const requestedRoot = root === undefined || root === null ? path.join(baseCwd, '.restaurant') : root;
  const canonicalRoot = canonicalizeTargetPath(requestedRoot, baseCwd);

  const resolvedProject = project === undefined || project === null ? defaultProjectForRoot(canonicalRoot) : project;
  if (
    typeof resolvedProject !== 'string' ||
    !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(resolvedProject)
  ) {
    fail(
      'PUBLIC_INIT_INVALID',
      'project must be a valid identifier: 1-80 lowercase letters, digits, dot, underscore, or hyphen, starting with a lowercase letter or digit.',
    );
  }
  const resolvedVersion = singleLine(version, '0.0.0', 'version');
  const resolvedCommit = singleLine(commit, '0000000', 'commit');
  const resolvedTitle = singleLine(title, `${resolvedProject} menu`, 'title');
  const resolvedSummary = singleLine(
    summary,
    'An unreviewed maintainer-authored starter for this public project menu.',
    'summary',
  );

  const existing = lstatOrNull(canonicalRoot);
  let rootCreated = false;
  if (existing !== null) {
    if (existing.isSymbolicLink()) {
      fail('PUBLIC_TARGET_UNSAFE', 'The init target is a symlink or junction; refusing to follow it. Nothing was written.');
    }
    if (!existing.isDirectory()) {
      fail('PUBLIC_TARGET_EXISTS', 'The init target already exists and is not an empty directory; nothing was overwritten.');
    }
    let contents;
    try {
      contents = fs.readdirSync(canonicalRoot);
    } catch {
      fail('PUBLIC_TARGET_UNSAFE', 'The init target cannot be read; nothing was written.');
    }
    if (contents.length > 0) {
      fail('PUBLIC_TARGET_EXISTS', 'The init target already contains files or directories; nothing was overwritten.');
    }
  } else {
    try {
      fs.mkdirSync(canonicalRoot, { recursive: true });
      rootCreated = true;
    } catch {
      fail('PUBLIC_TARGET_UNSAFE', 'The init target could not be created; nothing was written.');
    }
  }

  // The directory may have been populated while we were preparing.
  try {
    const checkStat = fs.lstatSync(canonicalRoot);
    if (!checkStat.isDirectory() || checkStat.isSymbolicLink()) {
      fail('PUBLIC_TARGET_UNSAFE', 'The init target is not a plain directory; nothing was written.');
    }
    if (fs.readdirSync(canonicalRoot).length > 0) {
      fail('PUBLIC_TARGET_EXISTS', 'The init target is no longer empty; nothing was overwritten.');
    }
  } catch (error) {
    if (error instanceof PublicationError) throw error;
    fail('PUBLIC_TARGET_UNSAFE', 'The init target could not be verified; nothing was written.');
  }

  const manifest = {
    format: PUBLIC_FORMAT,
    project: resolvedProject,
    revision: 1,
    applies_to: { version: resolvedVersion, commit: resolvedCommit },
    entrypoint: 'MENU.md',
    documents: [
      {
        key: 'project-menu',
        kind: 'note',
        title: resolvedTitle,
        version: 1,
        status: 'active',
        scopes: [],
        source: 'maintainer-draft',
        path: 'MENU.md',
        summary: resolvedSummary,
      },
    ],
  };
  const manifestBuffer = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const menuBuffer = Buffer.from(initMenuBody({ project: resolvedProject, title: resolvedTitle, summary: resolvedSummary }), 'utf8');

  const createdFiles = [];
  const rollback = () => {
    for (const filePath of createdFiles.reverse()) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        // best-effort
      }
    }
    if (rootCreated) {
      try {
        if (fs.readdirSync(canonicalRoot).length === 0) fs.rmdirSync(canonicalRoot);
      } catch {
        // best-effort
      }
    }
  };
  const writeNew = (name, buffer) => {
    const filePath = path.join(canonicalRoot, name);
    let fd;
    try {
      fd = fs.openSync(filePath, 'wx', 0o644);
      createdFiles.push(filePath);
      fs.writeFileSync(fd, buffer);
    } catch {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
      rollback();
      fail('PUBLIC_INIT_WRITE_FAILED', 'Could not write the new public object; any partial files were removed.');
    }
    try {
      fs.closeSync(fd);
    } catch {
      rollback();
      fail('PUBLIC_INIT_WRITE_FAILED', 'Could not finish writing the new public object; any partial files were removed.');
    }
  };

  try {
    writeNew(PUBLIC_MANIFEST, manifestBuffer);
    writeNew('MENU.md', menuBuffer);
  } catch (error) {
    throw error;
  }

  let verification;
  try {
    verification = inspectPublicObject({ root: canonicalRoot });
  } catch {
    verification = null;
  }
  if (
    !verification ||
    verification.ok !== true ||
    verification.mode !== 'standard' ||
    verification.format !== PUBLIC_FORMAT
  ) {
    rollback();
    fail(
      'PUBLIC_INIT_INVALID',
      'The newly written skeleton did not pass public-object validation and was removed; nothing was kept.',
    );
  }

  return {
    ok: true,
    mode: 'initialized',
    root: canonicalRoot,
    target_root: canonicalRoot,
    format: PUBLIC_FORMAT,
    project: resolvedProject,
    revision: 1,
    entrypoint: 'MENU.md',
    applies_to: { version: resolvedVersion, commit: resolvedCommit },
    manifest_sha256: sha256Hex(manifestBuffer),
    files: {
      'MENU.md': sha256Hex(menuBuffer),
      'manifest.json': sha256Hex(manifestBuffer),
    },
    warnings: [
      'Initialized an unreviewed maintainer draft skeleton. It is a standard public object at revision 1 but has no approval record; review every document before publishing.',
    ],
  };
}

export { PUBLIC_DRAFT_FORMAT };
