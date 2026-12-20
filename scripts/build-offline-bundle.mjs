#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BUNDLE_FORMAT = 'agent-lavatory-offline-v1';
const INSTALL_FORMAT = 'agent-lavatory-offline-v1';
const PACKAGE_NAME = 'agent-lavatory';
const NODE_ENGINE = '>=24';
const MANIFEST_NAME = 'manifest.sha256.json';
const INSTALLER_NAME = 'install-offline.mjs';

function fail(code, detail) {
  const error = new Error(detail ? `${code}: ${detail}` : code);
  error.code = code;
  if (detail) error.detail = detail;
  return error;
}

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function isWithin(parent, child) {
  const p = process.platform === 'win32' ? path.resolve(parent).toLowerCase() : path.resolve(parent);
  const c = process.platform === 'win32' ? path.resolve(child).toLowerCase() : path.resolve(child);
  const rel = path.relative(p, c);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function lstatMaybe(target) {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

function validateInstalledRelPath(relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0) {
    return 'installed_files path must be a non-empty string';
  }
  if (relPath.includes('\\') || relPath.includes('\0')) {
    return `installed_files path contains invalid characters: ${relPath}`;
  }
  if (relPath.startsWith('/') || path.posix.isAbsolute(relPath) || /^[A-Za-z]:/.test(relPath)) {
    return `installed_files path must be relative: ${relPath}`;
  }
  const segments = relPath.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return `installed_files path contains invalid segment: ${relPath}`;
  }
  if (path.posix.normalize(relPath) !== relPath) {
    return `installed_files path is not normalized: ${relPath}`;
  }
  if (segments.length < 2 || (segments[0] !== 'node_modules' && segments[0] !== 'bin')) {
    return `installed_files path must be under node_modules/ or bin/: ${relPath}`;
  }
  return null;
}

function validateInstallMarker(marker) {
  if (!marker || typeof marker !== 'object' || Array.isArray(marker)) {
    return 'install marker must be a JSON object';
  }
  if (marker.format !== INSTALL_FORMAT) {
    return `unexpected install marker format: ${String(marker.format)}`;
  }
  if (marker.package !== PACKAGE_NAME) {
    return `unexpected install marker package: ${String(marker.package)}`;
  }
  const installedFiles = marker.installed_files;
  if (!installedFiles || typeof installedFiles !== 'object' || Array.isArray(installedFiles)) {
    return 'install marker installed_files must be an object';
  }
  const entries = Object.entries(installedFiles);
  if (entries.length === 0) {
    return 'install marker installed_files must not be empty';
  }
  for (const [relPath, digest] of entries) {
    const pathError = validateInstalledRelPath(relPath);
    if (pathError) return pathError;
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) {
      return `installed_files digest is invalid for ${relPath}`;
    }
  }
  return null;
}

function readInstallMarker(markerPath) {
  const stat = lstatMaybe(markerPath);
  if (!stat) return { ok: false, code: 'MISSING' };
  if (stat.isSymbolicLink() || !stat.isFile()) {
    if (stat.isSymbolicLink()) {
      return {
        ok: false,
        code: 'UNINSTALL_UNSAFE_PATH',
        detail: 'install marker must not be a symlink',
      };
    }
    return {
      ok: false,
      code: 'INSTALL_MARKER_INVALID',
      detail: 'install marker must be a regular file',
    };
  }
  let marker;
  try {
    marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
  } catch (error) {
    return {
      ok: false,
      code: 'INSTALL_MARKER_INVALID',
      detail: `cannot parse install marker: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const validationError = validateInstallMarker(marker);
  if (validationError) {
    return { ok: false, code: 'INSTALL_MARKER_INVALID', detail: validationError };
  }
  return { ok: true, marker };
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function resolveRealTarget(target) {
  let current = path.resolve(target);
  const trailing = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      return trailing.length > 0 ? path.join(real, ...trailing.reverse()) : real;
    } catch (error) {
      if (!error || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) throw error;
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      trailing.push(path.basename(current));
      current = parent;
    }
  }
}

function hasLavatorySegment(target) {
  const segments = path.resolve(target).split(path.sep);
  return segments.some((segment) => segment.toLowerCase() === '.lavatory');
}

function copyFileEnsured(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}

function copyTree(sourceDir, targetDir, options = {}) {
  const skipNames = options.skipNames ?? new Set();
  fs.mkdirSync(targetDir, { recursive: true });
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    if (skipNames.has(entry.name)) continue;
    const sourcePath = path.join(sourceDir, entry.name);
    const targetPath = path.join(targetDir, entry.name);
    const stat = fs.lstatSync(sourcePath);
    if (stat.isSymbolicLink()) {
      throw fail('SYMLINK_NOT_ALLOWED', sourcePath);
    }
    if (stat.isDirectory()) {
      copyTree(sourcePath, targetPath, options);
    } else if (stat.isFile()) {
      copyFileEnsured(sourcePath, targetPath);
    } else {
      throw fail('UNSUPPORTED_FILE_TYPE', sourcePath);
    }
  }
}

function copyPackagedPath(sourceRoot, relativePath, packageTargetRoot) {
  const sourcePath = path.join(sourceRoot, relativePath);
  const stat = lstatMaybe(sourcePath);
  if (!stat) throw fail('PACKAGE_FILE_MISSING', relativePath);
  if (stat.isSymbolicLink()) throw fail('SYMLINK_NOT_ALLOWED', relativePath);
  const targetPath = path.join(packageTargetRoot, relativePath);
  if (stat.isDirectory()) {
    copyTree(sourcePath, targetPath);
  } else if (stat.isFile()) {
    copyFileEnsured(sourcePath, targetPath);
  } else {
    throw fail('UNSUPPORTED_FILE_TYPE', relativePath);
  }
}

function collectFilesRecursive(rootDir) {
  const files = [];
  const visit = (dirAbs, dirRel) => {
    for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
      const fullPath = path.join(dirAbs, entry.name);
      const relPath = dirRel ? `${dirRel}/${entry.name}` : entry.name;
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink()) throw fail('SYMLINK_NOT_ALLOWED', relPath);
      if (stat.isDirectory()) {
        visit(fullPath, relPath);
      } else if (stat.isFile()) {
        files.push({ fullPath, relPath });
      } else {
        throw fail('UNSUPPORTED_FILE_TYPE', relPath);
      }
    }
  };
  visit(rootDir, '');
  return files;
}

function parseNodeMajor(version = process.versions.node) {
  const parsed = Number.parseInt(String(version).split('.')[0], 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return 'manifest must be a JSON object';
  }
  if (manifest.format !== BUNDLE_FORMAT) return `unexpected format: ${String(manifest.format)}`;
  if (manifest.package !== PACKAGE_NAME) return `unexpected package: ${String(manifest.package)}`;
  if (typeof manifest.version !== 'string' || manifest.version.length === 0) {
    return 'manifest version must be a non-empty string';
  }
  if (manifest.node_engine !== NODE_ENGINE) {
    return `unexpected node_engine: ${String(manifest.node_engine)}`;
  }
  if (typeof manifest.created_at !== 'string' || manifest.created_at.length === 0) {
    return 'manifest created_at must be a non-empty string';
  }
  if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
    return 'manifest files must be an object';
  }
  const entries = Object.entries(manifest.files);
  if (entries.length === 0) return 'manifest files must not be empty';
  for (const [relPath, digest] of entries) {
    if (typeof relPath !== 'string' || !relPath.startsWith('payload/')) {
      return `manifest path must start with payload/: ${String(relPath)}`;
    }
    if (relPath.includes('\\') || relPath.includes('\0')) {
      return `manifest path contains invalid characters: ${relPath}`;
    }
    const segments = relPath.split('/');
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
      return `manifest path contains invalid segment: ${relPath}`;
    }
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) {
      return `manifest digest is invalid for ${relPath}`;
    }
  }
  return null;
}

function verifyBundleDirectory(bundleDir) {
  if (typeof bundleDir !== 'string' || bundleDir.length === 0) {
    return { ok: false, code: 'MANIFEST_INVALID', detail: 'bundleDir must be a non-empty string' };
  }
  if (parseNodeMajor() < 24) {
    return {
      ok: false,
      code: 'MANIFEST_INVALID',
      detail: `Node >= 24 required (found ${process.versions.node})`,
    };
  }
  const root = path.resolve(bundleDir);
  const manifestPath = path.join(root, MANIFEST_NAME);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    return {
      ok: false,
      code: 'MANIFEST_INVALID',
      detail: `cannot read ${MANIFEST_NAME}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const structureError = validateManifest(manifest);
  if (structureError) {
    return { ok: false, code: 'MANIFEST_INVALID', detail: structureError };
  }

  const payloadDir = path.join(root, 'payload');
  const payloadStat = lstatMaybe(payloadDir);
  if (!payloadStat) {
    return { ok: false, code: 'MANIFEST_MISSING_FILE', detail: 'payload directory is missing' };
  }
  if (payloadStat.isSymbolicLink()) {
    return { ok: false, code: 'MANIFEST_INVALID', detail: 'payload must not be a symlink' };
  }
  if (!payloadStat.isDirectory()) {
    return { ok: false, code: 'MANIFEST_MISSING_FILE', detail: 'payload is not a directory' };
  }

  const actualFiles = new Map();
  let walkError = null;
  const walk = (dirAbs, relDir) => {
    if (walkError) return;
    let entries;
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch (error) {
      walkError = {
        ok: false,
        code: 'MANIFEST_MISSING_FILE',
        detail: `cannot read ${relDir || 'payload'}: ${error instanceof Error ? error.message : String(error)}`,
      };
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dirAbs, entry.name);
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      let stat;
      try {
        stat = fs.lstatSync(fullPath);
      } catch (error) {
        walkError = {
          ok: false,
          code: 'MANIFEST_MISSING_FILE',
          detail: `cannot stat ${relPath}: ${error instanceof Error ? error.message : String(error)}`,
        };
        return;
      }
      if (stat.isSymbolicLink()) {
        walkError = { ok: false, code: 'MANIFEST_INVALID', detail: `payload symlink rejected: ${relPath}` };
        return;
      }
      if (stat.isDirectory()) {
        walk(fullPath, relPath);
        if (walkError) return;
      } else if (stat.isFile()) {
        actualFiles.set(relPath, fullPath);
      } else {
        walkError = { ok: false, code: 'MANIFEST_INVALID', detail: `non-regular payload entry: ${relPath}` };
        return;
      }
    }
  };
  walk(payloadDir, 'payload');
  if (walkError) return walkError;

  const expectedPaths = Object.keys(manifest.files).sort();
  for (const relPath of expectedPaths) {
    const fullPath = path.join(root, ...relPath.split('/'));
    const stat = lstatMaybe(fullPath);
    if (!stat) {
      return { ok: false, code: 'MANIFEST_MISSING_FILE', detail: `missing file: ${relPath}` };
    }
    if (stat.isSymbolicLink()) {
      return { ok: false, code: 'MANIFEST_INVALID', detail: `symlink rejected: ${relPath}` };
    }
    if (!stat.isFile()) {
      return { ok: false, code: 'MANIFEST_INVALID', detail: `not a regular file: ${relPath}` };
    }
    let digest;
    try {
      digest = sha256File(fullPath);
    } catch (error) {
      return {
        ok: false,
        code: 'MANIFEST_MISSING_FILE',
        detail: `cannot read ${relPath}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (digest !== manifest.files[relPath]) {
      return {
        ok: false,
        code: 'CHECKSUM_MISMATCH',
        detail: `checksum mismatch: ${relPath}`,
      };
    }
  }

  for (const relPath of [...actualFiles.keys()].sort()) {
    if (!Object.hasOwn(manifest.files, relPath)) {
      return { ok: false, code: 'MANIFEST_EXTRA_FILE', detail: `unexpected file: ${relPath}` };
    }
  }

  return { ok: true, fileCount: expectedPaths.length, version: manifest.version };
}

export function verifyOfflineBundle(bundleDir) {
  try {
    return verifyBundleDirectory(bundleDir);
  } catch (error) {
    return {
      ok: false,
      code: 'MANIFEST_INVALID',
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

function cmdShim(scriptName) {
  return [
    '@echo off',
    'setlocal',
    `node "%~dp0..\\node_modules\\agent-lavatory\\${scriptName}" %*`,
    'exit /b %ERRORLEVEL%',
    '',
  ].join('\r\n');
}

function posixShim(scriptName) {
  return [
    '#!/bin/sh',
    `exec node "$(dirname "$0")/../node_modules/agent-lavatory/${scriptName}" "$@"`,
    '',
  ].join('\n');
}

function writeShims(prefixDir) {
  const binDir = path.join(prefixDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const lavatoryCmd = path.join(binDir, 'lavatory.cmd');
  const agentCmd = path.join(binDir, 'agent-lavatory.cmd');
  const lavatorySh = path.join(binDir, 'lavatory');
  fs.writeFileSync(lavatoryCmd, cmdShim('cli.mjs'), 'utf8');
  fs.writeFileSync(agentCmd, cmdShim('launcher.mjs'), 'utf8');
  fs.writeFileSync(lavatorySh, posixShim('cli.mjs'), 'utf8');
  try {
    fs.chmodSync(lavatorySh, 0o755);
  } catch {
    // Best-effort permission bit on platforms without POSIX modes.
  }
  return {
    files: ['bin/lavatory.cmd', 'bin/agent-lavatory.cmd', 'bin/lavatory'],
  };
}

function writeInstallMarker(prefixDir, version, installedFiles) {
  const marker = {
    format: INSTALL_FORMAT,
    package: PACKAGE_NAME,
    version,
    installed_at: new Date().toISOString(),
    installed_files: installedFiles,
  };
  fs.writeFileSync(
    path.join(prefixDir, '.agent-lavatory-install.json'),
    `${JSON.stringify(marker, null, 2)}\n`,
    'utf8',
  );
}

function collectInstallInventory(prefixDir) {
  const entries = [];
  for (const top of ['node_modules', 'bin']) {
    const topPath = path.join(prefixDir, top);
    for (const file of collectFilesRecursive(topPath)) {
      entries.push({ relPath: `${top}/${file.relPath}`, digest: sha256File(file.fullPath) });
    }
  }
  entries.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  const inventory = {};
  for (const entry of entries) {
    inventory[entry.relPath] = entry.digest;
  }
  return inventory;
}

function validatePrefixInput(prefixDir) {
  if (typeof prefixDir !== 'string' || prefixDir.length === 0) {
    return { ok: false, code: 'PREFIX_INVALID', detail: 'prefixDir must be a non-empty string' };
  }
  const resolved = path.resolve(prefixDir);
  const stat = lstatMaybe(resolved);
  if (stat) {
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return { ok: false, code: 'PREFIX_INVALID', detail: 'prefixDir must be a directory' };
    }
    let entries;
    try {
      entries = fs.readdirSync(resolved);
    } catch (error) {
      return {
        ok: false,
        code: 'PREFIX_INVALID',
        detail: `cannot read prefixDir: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (entries.length > 0) {
      return { ok: false, code: 'PREFIX_NOT_EMPTY', detail: 'prefixDir must be empty' };
    }
  }
  return { ok: true, prefixDir: resolved };
}

export function installOfflineBundle({ bundleDir, prefixDir } = {}) {
  const verification = verifyOfflineBundle(bundleDir);
  if (!verification.ok) return verification;
  const prefixValidation = validatePrefixInput(prefixDir);
  if (!prefixValidation.ok) return prefixValidation;
  const prefix = prefixValidation.prefixDir;
  const bundleRoot = path.resolve(bundleDir);
  try {
    fs.mkdirSync(prefix, { recursive: true });
    const sourceModules = path.join(bundleRoot, 'payload', 'node_modules');
    const targetModules = path.join(prefix, 'node_modules');
    copyTree(sourceModules, targetModules);
    writeShims(prefix);
    const installedFiles = collectInstallInventory(prefix);
    writeInstallMarker(prefix, verification.version, installedFiles);
    return {
      ok: true,
      prefixDir: prefix,
      version: verification.version,
      fileCount: verification.fileCount,
    };
  } catch (error) {
    return {
      ok: false,
      code: error && typeof error.code === 'string' ? error.code : 'INSTALL_FAILED',
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

function collectInstalledDirs(installedFiles) {
  const dirs = new Set();
  for (const relPath of Object.keys(installedFiles)) {
    const segments = relPath.split('/');
    for (let index = 1; index < segments.length; index += 1) {
      dirs.add(segments.slice(0, index).join('/'));
    }
  }
  return [...dirs].sort((a, b) => {
    const depthDiff = b.split('/').length - a.split('/').length;
    if (depthDiff !== 0) return depthDiff;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

function precheckUninstall(prefixDir, installedFiles) {
  const seen = new Map();
  let failure = null;
  const walk = (dirAbs, relDir) => {
    if (failure) return;
    let entries;
    try {
      entries = fs.readdirSync(dirAbs);
    } catch (error) {
      failure = {
        ok: false,
        code: 'UNINSTALL_FAILED',
        detail: `cannot read ${relDir || '.'}: ${error instanceof Error ? error.message : String(error)}`,
      };
      return;
    }
    for (const name of entries) {
      const fullPath = path.join(dirAbs, name);
      const relPath = relDir ? `${relDir}/${name}` : name;
      let stat;
      try {
        stat = fs.lstatSync(fullPath);
      } catch (error) {
        failure = {
          ok: false,
          code: 'UNINSTALL_FAILED',
          detail: `cannot stat ${relPath}: ${error instanceof Error ? error.message : String(error)}`,
        };
        return;
      }
      if (stat.isSymbolicLink()) {
        failure = {
          ok: false,
          code: 'UNINSTALL_UNEXPECTED_SYMLINK',
          detail: `symlink rejected: ${relPath}`,
        };
        return;
      }
      if (stat.isDirectory()) {
        walk(fullPath, relPath);
        if (failure) return;
        continue;
      }
      if (!stat.isFile()) {
        failure = {
          ok: false,
          code: 'UNINSTALL_UNEXPECTED_FILE',
          detail: `non-regular entry: ${relPath}`,
        };
        return;
      }
      if (relDir === '' && relPath === '.agent-lavatory-install.json') continue;
      if (!Object.hasOwn(installedFiles, relPath)) {
        failure = {
          ok: false,
          code: 'UNINSTALL_UNEXPECTED_FILE',
          detail: `unexpected file: ${relPath}`,
        };
        return;
      }
      let digest;
      try {
        digest = sha256File(fullPath);
      } catch (error) {
        failure = {
          ok: false,
          code: 'UNINSTALL_FAILED',
          detail: `cannot read ${relPath}: ${error instanceof Error ? error.message : String(error)}`,
        };
        return;
      }
      if (digest !== installedFiles[relPath]) {
        failure = {
          ok: false,
          code: 'UNINSTALL_MODIFIED_FILE',
          detail: `modified file: ${relPath}`,
        };
        return;
      }
      seen.set(relPath, fullPath);
    }
  };
  walk(prefixDir, '');
  if (failure) return failure;
  for (const relPath of Object.keys(installedFiles).sort()) {
    if (!seen.has(relPath)) {
      return {
        ok: false,
        code: 'UNINSTALL_MODIFIED_FILE',
        detail: `missing installed file: ${relPath}`,
      };
    }
  }
  return { ok: true, seen };
}

export function uninstallOfflineBundle({ prefixDir } = {}) {
  if (typeof prefixDir !== 'string' || prefixDir.length === 0) {
    return { ok: false, code: 'PREFIX_INVALID', detail: 'prefixDir must be a non-empty string' };
  }
  const prefix = path.resolve(prefixDir);
  try {
    const prefixStat = lstatMaybe(prefix);
    if (!prefixStat) {
      return { ok: true, removed: false, prefixDir: prefix, prefixRemoved: false };
    }
    if (prefixStat.isSymbolicLink()) {
      return { ok: false, code: 'UNINSTALL_UNSAFE_PATH', detail: 'prefixDir must not be a symlink' };
    }
    if (!prefixStat.isDirectory()) {
      return { ok: false, code: 'PREFIX_INVALID', detail: 'prefixDir must be a directory' };
    }
    const markerPath = path.join(prefix, '.agent-lavatory-install.json');
    const nodeModulesPath = path.join(prefix, 'node_modules');
    const binPath = path.join(prefix, 'bin');
    const markerStat = lstatMaybe(markerPath);
    if (!markerStat) {
      const hasAny = lstatMaybe(nodeModulesPath) !== null || lstatMaybe(binPath) !== null;
      if (!hasAny) {
        return { ok: true, removed: false, prefixDir: prefix, prefixRemoved: false };
      }
      return {
        ok: false,
        code: 'NOT_INSTALLED',
        detail: 'install marker missing; refusing to remove unrelated files',
      };
    }
    if (markerStat.isSymbolicLink()) {
      return {
        ok: false,
        code: 'UNINSTALL_UNSAFE_PATH',
        detail: 'install marker must not be a symlink',
      };
    }
    const markerResult = readInstallMarker(markerPath);
    if (!markerResult.ok) {
      return {
        ok: false,
        code: markerResult.code,
        detail: markerResult.detail,
      };
    }
    const installedFiles = markerResult.marker.installed_files;
    const precheck = precheckUninstall(prefix, installedFiles);
    if (!precheck.ok) return precheck;
    const removedPaths = [];
    if (lstatMaybe(nodeModulesPath) !== null) removedPaths.push('node_modules');
    if (lstatMaybe(binPath) !== null) removedPaths.push('bin');
    removedPaths.push('.agent-lavatory-install.json');
    for (const relPath of Object.keys(installedFiles).sort()) {
      fs.unlinkSync(precheck.seen.get(relPath));
    }
    fs.unlinkSync(markerPath);
    for (const relDir of collectInstalledDirs(installedFiles)) {
      const dirPath = path.join(prefix, ...relDir.split('/'));
      try {
        fs.rmdirSync(dirPath);
      } catch (error) {
        if (!error || !['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
      }
    }
    let prefixRemoved = false;
    try {
      fs.rmdirSync(prefix);
      prefixRemoved = true;
    } catch (error) {
      if (!error || !['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(error.code)) throw error;
    }
    return {
      ok: true,
      removed: true,
      prefixDir: prefix,
      prefixRemoved,
      removedPaths,
    };
  } catch (error) {
    return {
      ok: false,
      code: error && typeof error.code === 'string' && error.code.startsWith('UNINSTALL_')
        ? error.code
        : 'UNINSTALL_FAILED',
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

const INSTALL_OFFLINE_SOURCE = String.raw`#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BUNDLE_FORMAT = 'agent-lavatory-offline-v1';
const INSTALL_FORMAT = 'agent-lavatory-offline-v1';
const PACKAGE_NAME = 'agent-lavatory';
const NODE_ENGINE = '>=24';
const MANIFEST_NAME = 'manifest.sha256.json';

function lstatMaybe(target) {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

function validateInstalledRelPath(relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0) {
    return 'installed_files path must be a non-empty string';
  }
  if (relPath.includes('\\') || relPath.includes('\0')) {
    return 'installed_files path contains invalid characters: ' + relPath;
  }
  if (relPath.startsWith('/') || path.posix.isAbsolute(relPath) || /^[A-Za-z]:/.test(relPath)) {
    return 'installed_files path must be relative: ' + relPath;
  }
  const segments = relPath.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return 'installed_files path contains invalid segment: ' + relPath;
  }
  if (path.posix.normalize(relPath) !== relPath) {
    return 'installed_files path is not normalized: ' + relPath;
  }
  if (segments.length < 2 || (segments[0] !== 'node_modules' && segments[0] !== 'bin')) {
    return 'installed_files path must be under node_modules/ or bin/: ' + relPath;
  }
  return null;
}

function validateInstallMarker(marker) {
  if (!marker || typeof marker !== 'object' || Array.isArray(marker)) {
    return 'install marker must be a JSON object';
  }
  if (marker.format !== INSTALL_FORMAT) {
    return 'unexpected install marker format: ' + String(marker.format);
  }
  if (marker.package !== PACKAGE_NAME) {
    return 'unexpected install marker package: ' + String(marker.package);
  }
  const installedFiles = marker.installed_files;
  if (!installedFiles || typeof installedFiles !== 'object' || Array.isArray(installedFiles)) {
    return 'install marker installed_files must be an object';
  }
  const entries = Object.entries(installedFiles);
  if (entries.length === 0) {
    return 'install marker installed_files must not be empty';
  }
  for (const entry of entries) {
    const relPath = entry[0];
    const digest = entry[1];
    const pathError = validateInstalledRelPath(relPath);
    if (pathError) return pathError;
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) {
      return 'installed_files digest is invalid for ' + relPath;
    }
  }
  return null;
}

function readInstallMarker(markerPath) {
  const stat = lstatMaybe(markerPath);
  if (!stat) return { ok: false, code: 'MISSING' };
  if (stat.isSymbolicLink() || !stat.isFile()) {
    if (stat.isSymbolicLink()) {
      return { ok: false, code: 'UNINSTALL_UNSAFE_PATH', detail: 'install marker must not be a symlink' };
    }
    return { ok: false, code: 'INSTALL_MARKER_INVALID', detail: 'install marker must be a regular file' };
  }
  let marker;
  try {
    marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
  } catch (error) {
    return {
      ok: false,
      code: 'INSTALL_MARKER_INVALID',
      detail: 'cannot parse install marker: ' + (error instanceof Error ? error.message : String(error)),
    };
  }
  const validationError = validateInstallMarker(marker);
  if (validationError) {
    return { ok: false, code: 'INSTALL_MARKER_INVALID', detail: validationError };
  }
  return { ok: true, marker };
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return 'manifest must be a JSON object';
  }
  if (manifest.format !== BUNDLE_FORMAT) return 'unexpected format: ' + String(manifest.format);
  if (manifest.package !== PACKAGE_NAME) return 'unexpected package: ' + String(manifest.package);
  if (typeof manifest.version !== 'string' || manifest.version.length === 0) {
    return 'manifest version must be a non-empty string';
  }
  if (manifest.node_engine !== NODE_ENGINE) return 'unexpected node_engine: ' + String(manifest.node_engine);
  if (typeof manifest.created_at !== 'string' || manifest.created_at.length === 0) {
    return 'manifest created_at must be a non-empty string';
  }
  if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
    return 'manifest files must be an object';
  }
  const entries = Object.entries(manifest.files);
  if (entries.length === 0) return 'manifest files must not be empty';
  for (const [relPath, digest] of entries) {
    if (typeof relPath !== 'string' || !relPath.startsWith('payload/')) {
      return 'manifest path must start with payload/: ' + String(relPath);
    }
    if (relPath.includes('\\') || relPath.includes('\0')) {
      return 'manifest path contains invalid characters: ' + relPath;
    }
    const segments = relPath.split('/');
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
      return 'manifest path contains invalid segment: ' + relPath;
    }
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) {
      return 'manifest digest is invalid for ' + relPath;
    }
  }
  return null;
}

function verifyBundle(bundleDir) {
  const major = Number.parseInt(String(process.versions.node).split('.')[0], 10);
  if (!Number.isFinite(major) || major < 24) {
    return { ok: false, code: 'NODE_VERSION_UNSUPPORTED', detail: 'Node >= 24 required (found ' + process.versions.node + ')' };
  }
  const root = path.resolve(bundleDir);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(root, MANIFEST_NAME), 'utf8'));
  } catch (error) {
    return { ok: false, code: 'MANIFEST_INVALID', detail: 'cannot read ' + MANIFEST_NAME + ': ' + (error instanceof Error ? error.message : String(error)) };
  }
  const structureError = validateManifest(manifest);
  if (structureError) return { ok: false, code: 'MANIFEST_INVALID', detail: structureError };

  const payloadDir = path.join(root, 'payload');
  const payloadStat = lstatMaybe(payloadDir);
  if (!payloadStat) return { ok: false, code: 'MANIFEST_MISSING_FILE', detail: 'payload directory is missing' };
  if (payloadStat.isSymbolicLink()) return { ok: false, code: 'MANIFEST_INVALID', detail: 'payload must not be a symlink' };
  if (!payloadStat.isDirectory()) return { ok: false, code: 'MANIFEST_MISSING_FILE', detail: 'payload is not a directory' };

  const actualFiles = new Map();
  let walkError = null;
  const walk = (dirAbs, relDir) => {
    if (walkError) return;
    let entries;
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch (error) {
      walkError = { ok: false, code: 'MANIFEST_MISSING_FILE', detail: 'cannot read ' + (relDir || 'payload') };
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dirAbs, entry.name);
      const relPath = relDir ? relDir + '/' + entry.name : entry.name;
      let stat;
      try {
        stat = fs.lstatSync(fullPath);
      } catch (error) {
        walkError = { ok: false, code: 'MANIFEST_MISSING_FILE', detail: 'cannot stat ' + relPath };
        return;
      }
      if (stat.isSymbolicLink()) {
        walkError = { ok: false, code: 'MANIFEST_INVALID', detail: 'payload symlink rejected: ' + relPath };
        return;
      }
      if (stat.isDirectory()) {
        walk(fullPath, relPath);
        if (walkError) return;
      } else if (stat.isFile()) {
        actualFiles.set(relPath, fullPath);
      } else {
        walkError = { ok: false, code: 'MANIFEST_INVALID', detail: 'non-regular payload entry: ' + relPath };
        return;
      }
    }
  };
  walk(payloadDir, 'payload');
  if (walkError) return walkError;

  const expectedPaths = Object.keys(manifest.files).sort();
  for (const relPath of expectedPaths) {
    const fullPath = path.join(root, ...relPath.split('/'));
    const stat = lstatMaybe(fullPath);
    if (!stat) return { ok: false, code: 'MANIFEST_MISSING_FILE', detail: 'missing file: ' + relPath };
    if (stat.isSymbolicLink()) return { ok: false, code: 'MANIFEST_INVALID', detail: 'symlink rejected: ' + relPath };
    if (!stat.isFile()) return { ok: false, code: 'MANIFEST_INVALID', detail: 'not a regular file: ' + relPath };
    let digest;
    try {
      digest = sha256File(fullPath);
    } catch (error) {
      return { ok: false, code: 'MANIFEST_MISSING_FILE', detail: 'cannot read ' + relPath };
    }
    if (digest !== manifest.files[relPath]) {
      return { ok: false, code: 'CHECKSUM_MISMATCH', detail: 'checksum mismatch: ' + relPath };
    }
  }
  for (const relPath of [...actualFiles.keys()].sort()) {
    if (!Object.hasOwn(manifest.files, relPath)) {
      return { ok: false, code: 'MANIFEST_EXTRA_FILE', detail: 'unexpected file: ' + relPath };
    }
  }
  return { ok: true, fileCount: expectedPaths.length, version: manifest.version };
}

function copyTree(sourceDir, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    const sourcePath = path.join(sourceDir, entry.name);
    const targetPath = path.join(targetDir, entry.name);
    const stat = fs.lstatSync(sourcePath);
    if (stat.isSymbolicLink()) throw Object.assign(new Error('symlink rejected: ' + sourcePath), { code: 'SYMLINK_NOT_ALLOWED' });
    if (stat.isDirectory()) {
      copyTree(sourcePath, targetPath);
    } else if (stat.isFile()) {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.copyFileSync(sourcePath, targetPath);
    } else {
      throw Object.assign(new Error('unsupported entry: ' + sourcePath), { code: 'UNSUPPORTED_FILE_TYPE' });
    }
  }
}

function cmdShim(scriptName) {
  return [
    '@echo off',
    'setlocal',
    'node "%~dp0..\\node_modules\\agent-lavatory\\' + scriptName + '" %*',
    'exit /b %ERRORLEVEL%',
    '',
  ].join('\r\n');
}

function posixShim(scriptName) {
  return [
    '#!/bin/sh',
    'exec node "$(dirname "$0")/../node_modules/agent-lavatory/' + scriptName + '" "$@"',
    '',
  ].join('\n');
}

function collectInstallInventory(prefixDir) {
  const entries = [];
  const visit = (dirAbs, relDir) => {
    for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
      const fullPath = path.join(dirAbs, entry.name);
      const relPath = relDir ? relDir + '/' + entry.name : entry.name;
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        throw Object.assign(new Error('symlink rejected: ' + relPath), { code: 'SYMLINK_NOT_ALLOWED' });
      }
      if (stat.isDirectory()) {
        visit(fullPath, relPath);
      } else if (stat.isFile()) {
        entries.push({ relPath: relPath, digest: sha256File(fullPath) });
      } else {
        throw Object.assign(new Error('unsupported entry: ' + relPath), { code: 'UNSUPPORTED_FILE_TYPE' });
      }
    }
  };
  for (const top of ['node_modules', 'bin']) {
    visit(path.join(prefixDir, top), top);
  }
  entries.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  const inventory = {};
  for (const entry of entries) {
    inventory[entry.relPath] = entry.digest;
  }
  return inventory;
}

function install(bundleDir, prefixDir, verification) {
  const resolvedPrefix = path.resolve(prefixDir);
  const prefixStat = lstatMaybe(resolvedPrefix);
  if (prefixStat) {
    if (prefixStat.isSymbolicLink() || !prefixStat.isDirectory()) {
      return { ok: false, code: 'PREFIX_INVALID', detail: 'prefixDir must be a directory' };
    }
    let entries;
    try {
      entries = fs.readdirSync(resolvedPrefix);
    } catch (error) {
      return {
        ok: false,
        code: 'PREFIX_INVALID',
        detail: 'cannot read prefixDir: ' + (error instanceof Error ? error.message : String(error)),
      };
    }
    if (entries.length > 0) {
      return { ok: false, code: 'PREFIX_NOT_EMPTY', detail: 'prefixDir must be empty' };
    }
  }
  try {
    fs.mkdirSync(resolvedPrefix, { recursive: true });
    const sourceModules = path.join(path.resolve(bundleDir), 'payload', 'node_modules');
    const targetModules = path.join(resolvedPrefix, 'node_modules');
    copyTree(sourceModules, targetModules);

    const binDir = path.join(resolvedPrefix, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const lavatorySh = path.join(binDir, 'lavatory');
    fs.writeFileSync(path.join(binDir, 'lavatory.cmd'), cmdShim('cli.mjs'), 'utf8');
    fs.writeFileSync(path.join(binDir, 'agent-lavatory.cmd'), cmdShim('launcher.mjs'), 'utf8');
    fs.writeFileSync(lavatorySh, posixShim('cli.mjs'), 'utf8');
    try {
      fs.chmodSync(lavatorySh, 0o755);
    } catch {
      // Best-effort permission bit on platforms without POSIX modes.
    }

    const installedFiles = collectInstallInventory(resolvedPrefix);
    const marker = {
      format: INSTALL_FORMAT,
      package: PACKAGE_NAME,
      version: verification.version,
      installed_at: new Date().toISOString(),
      installed_files: installedFiles,
    };
    fs.writeFileSync(
      path.join(resolvedPrefix, '.agent-lavatory-install.json'),
      JSON.stringify(marker, null, 2) + '\n',
      'utf8'
    );
    return { ok: true, prefixDir: resolvedPrefix, version: verification.version, fileCount: verification.fileCount };
  } catch (error) {
    return {
      ok: false,
      code: error && typeof error.code === 'string' ? error.code : 'INSTALL_FAILED',
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

function collectInstalledDirs(installedFiles) {
  const dirs = new Set();
  for (const relPath of Object.keys(installedFiles)) {
    const segments = relPath.split('/');
    for (let index = 1; index < segments.length; index += 1) {
      dirs.add(segments.slice(0, index).join('/'));
    }
  }
  return [...dirs].sort((a, b) => {
    const depthDiff = b.split('/').length - a.split('/').length;
    if (depthDiff !== 0) return depthDiff;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

function precheckUninstall(prefixDir, installedFiles) {
  const seen = new Map();
  let failure = null;
  const walk = (dirAbs, relDir) => {
    if (failure) return;
    let entries;
    try {
      entries = fs.readdirSync(dirAbs);
    } catch (error) {
      failure = {
        ok: false,
        code: 'UNINSTALL_FAILED',
        detail: 'cannot read ' + (relDir || '.') + ': ' + (error instanceof Error ? error.message : String(error)),
      };
      return;
    }
    for (const name of entries) {
      const fullPath = path.join(dirAbs, name);
      const relPath = relDir ? relDir + '/' + name : name;
      let stat;
      try {
        stat = fs.lstatSync(fullPath);
      } catch (error) {
        failure = {
          ok: false,
          code: 'UNINSTALL_FAILED',
          detail: 'cannot stat ' + relPath + ': ' + (error instanceof Error ? error.message : String(error)),
        };
        return;
      }
      if (stat.isSymbolicLink()) {
        failure = {
          ok: false,
          code: 'UNINSTALL_UNEXPECTED_SYMLINK',
          detail: 'symlink rejected: ' + relPath,
        };
        return;
      }
      if (stat.isDirectory()) {
        walk(fullPath, relPath);
        if (failure) return;
        continue;
      }
      if (!stat.isFile()) {
        failure = {
          ok: false,
          code: 'UNINSTALL_UNEXPECTED_FILE',
          detail: 'non-regular entry: ' + relPath,
        };
        return;
      }
      if (relDir === '' && relPath === '.agent-lavatory-install.json') continue;
      if (!Object.hasOwn(installedFiles, relPath)) {
        failure = {
          ok: false,
          code: 'UNINSTALL_UNEXPECTED_FILE',
          detail: 'unexpected file: ' + relPath,
        };
        return;
      }
      let digest;
      try {
        digest = sha256File(fullPath);
      } catch (error) {
        failure = {
          ok: false,
          code: 'UNINSTALL_FAILED',
          detail: 'cannot read ' + relPath + ': ' + (error instanceof Error ? error.message : String(error)),
        };
        return;
      }
      if (digest !== installedFiles[relPath]) {
        failure = {
          ok: false,
          code: 'UNINSTALL_MODIFIED_FILE',
          detail: 'modified file: ' + relPath,
        };
        return;
      }
      seen.set(relPath, fullPath);
    }
  };
  walk(prefixDir, '');
  if (failure) return failure;
  for (const relPath of Object.keys(installedFiles).sort()) {
    if (!seen.has(relPath)) {
      return {
        ok: false,
        code: 'UNINSTALL_MODIFIED_FILE',
        detail: 'missing installed file: ' + relPath,
      };
    }
  }
  return { ok: true, seen };
}

function uninstall(prefixDir) {
  const resolvedPrefix = path.resolve(prefixDir);
  try {
    const prefixStat = lstatMaybe(resolvedPrefix);
    if (!prefixStat) return { ok: true, removed: false, prefixDir: resolvedPrefix, prefixRemoved: false };
    if (prefixStat.isSymbolicLink()) {
      return { ok: false, code: 'UNINSTALL_UNSAFE_PATH', detail: 'prefixDir must not be a symlink' };
    }
    if (!prefixStat.isDirectory()) {
      return { ok: false, code: 'PREFIX_INVALID', detail: 'prefixDir must be a directory' };
    }
    const markerPath = path.join(resolvedPrefix, '.agent-lavatory-install.json');
    const nodeModulesPath = path.join(resolvedPrefix, 'node_modules');
    const binPath = path.join(resolvedPrefix, 'bin');
    const markerStat = lstatMaybe(markerPath);
    if (!markerStat) {
      const hasAny = lstatMaybe(nodeModulesPath) !== null || lstatMaybe(binPath) !== null;
      if (!hasAny) return { ok: true, removed: false, prefixDir: resolvedPrefix, prefixRemoved: false };
      return { ok: false, code: 'NOT_INSTALLED', detail: 'install marker missing; refusing to remove unrelated files' };
    }
    if (markerStat.isSymbolicLink()) {
      return { ok: false, code: 'UNINSTALL_UNSAFE_PATH', detail: 'install marker must not be a symlink' };
    }
    const markerResult = readInstallMarker(markerPath);
    if (!markerResult.ok) {
      return { ok: false, code: markerResult.code, detail: markerResult.detail };
    }
    const installedFiles = markerResult.marker.installed_files;
    const precheck = precheckUninstall(resolvedPrefix, installedFiles);
    if (!precheck.ok) return precheck;
    const removedPaths = [];
    if (lstatMaybe(nodeModulesPath) !== null) removedPaths.push('node_modules');
    if (lstatMaybe(binPath) !== null) removedPaths.push('bin');
    removedPaths.push('.agent-lavatory-install.json');
    for (const relPath of Object.keys(installedFiles).sort()) {
      fs.unlinkSync(precheck.seen.get(relPath));
    }
    fs.unlinkSync(markerPath);
    for (const relDir of collectInstalledDirs(installedFiles)) {
      const dirPath = path.join(resolvedPrefix, ...relDir.split('/'));
      try {
        fs.rmdirSync(dirPath);
      } catch (error) {
        if (!error || !['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
      }
    }
    let prefixRemoved = false;
    try {
      fs.rmdirSync(resolvedPrefix);
      prefixRemoved = true;
    } catch (error) {
      if (!error || !['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(error.code)) throw error;
    }
    return { ok: true, removed: true, prefixDir: resolvedPrefix, prefixRemoved, removedPaths };
  } catch (error) {
    return {
      ok: false,
      code: error && typeof error.code === 'string' && error.code.startsWith('UNINSTALL_')
        ? error.code
        : 'UNINSTALL_FAILED',
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

function parseArgs(argv) {
  const options = { verifyOnly: false, uninstall: false, json: false, prefixDir: null, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--verify-only') {
      options.verifyOnly = true;
    } else if (arg === '--uninstall') {
      options.uninstall = true;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--prefix') {
      const value = argv[index + 1];
      if (typeof value !== 'string' || value.length === 0) {
        throw Object.assign(new Error('--prefix requires a directory'), { code: 'USAGE_ERROR' });
      }
      options.prefixDir = value;
      index += 1;
    } else if (arg.startsWith('--prefix=')) {
      const value = arg.slice('--prefix='.length);
      if (value.length === 0) {
        throw Object.assign(new Error('--prefix requires a directory'), { code: 'USAGE_ERROR' });
      }
      options.prefixDir = value;
    } else {
      throw Object.assign(new Error('unknown argument: ' + arg), { code: 'USAGE_ERROR' });
    }
  }
  return options;
}

function emit(result, json, okMessage) {
  if (json) {
    process.stdout.write(JSON.stringify(result) + '\n');
  } else if (result.ok) {
    process.stdout.write((okMessage || 'OK') + '\n');
  } else {
    process.stderr.write(String(result.code || 'ERROR') + (result.detail ? ': ' + result.detail : '') + '\n');
  }
  process.exitCode = result.ok ? 0 : 1;
}

const USAGE = 'Usage: node install-offline.mjs [--verify-only] [--prefix <dir>] [--uninstall --prefix <dir>] [--json]';
const bundleDir = path.dirname(fileURLToPath(import.meta.url));

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  const result = { ok: false, code: error.code || 'USAGE_ERROR', detail: error instanceof Error ? error.message : String(error) };
  emit(result, process.argv.includes('--json'), null);
  process.stderr.write(USAGE + '\n');
  process.exit(1);
}

if (options.help) {
  process.stdout.write(USAGE + '\n');
  process.exit(0);
}

const nodeMajor = Number.parseInt(String(process.versions.node).split('.')[0], 10);
if (!Number.isFinite(nodeMajor) || nodeMajor < 24) {
  emit(
    { ok: false, code: 'NODE_VERSION_UNSUPPORTED', detail: 'Node >= 24 required (found ' + process.versions.node + ')' },
    options.json,
    null
  );
  process.exit(1);
}

if (options.verifyOnly) {
  const result = verifyBundle(bundleDir);
  emit(result, options.json, 'OK ' + PACKAGE_NAME + ' offline bundle v' + result.version + ' (' + result.fileCount + ' files)');
  process.exit(result.ok ? 0 : 1);
}

if (!options.prefixDir) {
  emit({ ok: false, code: 'PREFIX_REQUIRED', detail: '--prefix <dir> is required' }, options.json, null);
  process.stderr.write(USAGE + '\n');
  process.exit(1);
}

if (options.uninstall) {
  const result = uninstall(options.prefixDir);
  emit(
    result,
    options.json,
    result.removed ? 'Uninstalled agent-lavatory from ' + result.prefixDir : 'Nothing to uninstall'
  );
  process.exit(result.ok ? 0 : 1);
}

const verification = verifyBundle(bundleDir);
if (!verification.ok) {
  emit(verification, options.json, null);
  process.exit(1);
}
const result = install(bundleDir, options.prefixDir, verification);
emit(
  result,
  options.json,
  result.ok
    ? 'Installed agent-lavatory v' + result.version + ' to ' + result.prefixDir + ' (' + result.fileCount + ' bundle files verified)'
    : null
);
process.exit(result.ok ? 0 : 1);
`;

export function buildOfflineBundle({ sourceRoot, outDir } = {}) {
  if (typeof sourceRoot !== 'string' || sourceRoot.length === 0) {
    throw fail('SOURCE_ROOT_REQUIRED', 'sourceRoot must be a non-empty string');
  }
  if (typeof outDir !== 'string' || outDir.length === 0) {
    throw fail('OUT_DIR_REQUIRED', 'outDir must be a non-empty string');
  }
  if (!path.isAbsolute(outDir)) {
    throw fail('OUT_DIR_NOT_ABSOLUTE', outDir);
  }

  const sourceResolved = path.resolve(sourceRoot);
  const sourceStat = lstatMaybe(sourceResolved);
  if (!sourceStat || !sourceStat.isDirectory()) {
    throw fail('SOURCE_ROOT_INVALID', sourceRoot);
  }
  const sourceReal = fs.realpathSync.native(sourceResolved);
  const outResolved = path.resolve(outDir);
  const outReal = resolveRealTarget(outResolved);

  if (hasLavatorySegment(outResolved) || hasLavatorySegment(outReal)) {
    throw fail('OUT_DIR_INSIDE_LAVATORY', outResolved);
  }
  if (
    isWithin(sourceResolved, outResolved) ||
    isWithin(sourceReal, outReal) ||
    isWithin(sourceResolved, outReal) ||
    isWithin(sourceReal, outResolved)
  ) {
    throw fail('OUT_DIR_INSIDE_SOURCE', outResolved);
  }

  const existingOut = lstatMaybe(outResolved);
  if (existingOut) {
    if (existingOut.isSymbolicLink() || !existingOut.isDirectory()) {
      throw fail('OUT_DIR_INVALID', outResolved);
    }
    if (fs.readdirSync(outResolved).length > 0) {
      throw fail('OUT_DIR_NOT_EMPTY', outResolved);
    }
  }
  const createdOutDir = existingOut === null;

  const packageJsonPath = path.join(sourceResolved, 'package.json');
  const packageLockPath = path.join(sourceResolved, 'package-lock.json');
  const licensePath = path.join(sourceResolved, 'LICENSE');
  let packageJson;
  let packageLock;
  try {
    packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  } catch (error) {
    throw fail('PACKAGE_JSON_INVALID', error instanceof Error ? error.message : String(error));
  }
  try {
    packageLock = JSON.parse(fs.readFileSync(packageLockPath, 'utf8'));
  } catch (error) {
    throw fail('PACKAGE_LOCK_INVALID', error instanceof Error ? error.message : String(error));
  }
  if (!fs.existsSync(licensePath)) {
    throw fail('LICENSE_MISSING', licensePath);
  }
  if (packageJson.name !== PACKAGE_NAME) {
    throw fail('PACKAGE_NAME_INVALID', String(packageJson.name));
  }
  if (typeof packageJson.version !== 'string' || packageJson.version.length === 0) {
    throw fail('PACKAGE_VERSION_INVALID', String(packageJson.version));
  }
  if (!Array.isArray(packageJson.files)) {
    throw fail('PACKAGE_FILES_INVALID', 'package.json files must be an array');
  }
  if (!packageLock || typeof packageLock !== 'object' || !packageLock.packages || typeof packageLock.packages !== 'object') {
    throw fail('PACKAGE_LOCK_INVALID', 'package-lock.json packages missing');
  }

  try {
    fs.mkdirSync(outResolved, { recursive: true });
    const payloadDir = path.join(outResolved, 'payload');
    const payloadModulesDir = path.join(payloadDir, 'node_modules');
    const packageTargetRoot = path.join(payloadModulesDir, PACKAGE_NAME);
    fs.mkdirSync(packageTargetRoot, { recursive: true });
    for (const entry of packageJson.files) {
      if (typeof entry !== 'string' || entry.length === 0) {
        throw fail('PACKAGE_FILES_INVALID', String(entry));
      }
      if (path.isAbsolute(entry) || entry.split(/[\\/]/).includes('..')) {
        throw fail('PACKAGE_FILES_INVALID', entry);
      }
      copyPackagedPath(sourceResolved, entry, packageTargetRoot);
    }
    copyFileEnsured(packageJsonPath, path.join(packageTargetRoot, 'package.json'));
    copyFileEnsured(licensePath, path.join(packageTargetRoot, 'LICENSE'));

    const dependencyKeys = Object.keys(packageLock.packages)
      .filter((key) => key.startsWith('node_modules/') && !key.split('/').includes('.bin'))
      .sort();
    for (const key of dependencyKeys) {
      const segments = key.split('/');
      if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
        throw fail('PACKAGE_LOCK_INVALID', `invalid dependency path: ${key}`);
      }
      const sourcePath = path.join(sourceResolved, ...segments);
      const stat = lstatMaybe(sourcePath);
      if (!stat) throw fail('PACKAGE_DEPENDENCY_MISSING', key);
      if (stat.isSymbolicLink()) throw fail('SYMLINK_NOT_ALLOWED', key);
      if (!stat.isDirectory()) throw fail('PACKAGE_DEPENDENCY_INVALID', key);
      const targetPath = path.join(payloadModulesDir, ...segments.slice(1));
      copyTree(sourcePath, targetPath, { skipNames: new Set(['.bin', 'node_modules']) });
    }

    const payloadFiles = collectFilesRecursive(payloadDir)
      .map((entry) => ({
        relPath: toPosix(path.relative(outResolved, entry.fullPath)),
        digest: sha256File(entry.fullPath),
      }))
      .sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
    const files = {};
    for (const entry of payloadFiles) {
      files[entry.relPath] = entry.digest;
    }
    const manifest = {
      format: BUNDLE_FORMAT,
      package: PACKAGE_NAME,
      version: packageJson.version,
      node_engine: NODE_ENGINE,
      created_at: new Date().toISOString(),
      files,
    };
    fs.writeFileSync(
      path.join(outResolved, MANIFEST_NAME),
      `${JSON.stringify(manifest, null, 2)}\n`,
      'utf8',
    );
    fs.writeFileSync(path.join(outResolved, INSTALLER_NAME), INSTALL_OFFLINE_SOURCE, 'utf8');
    try {
      fs.chmodSync(path.join(outResolved, INSTALLER_NAME), 0o755);
    } catch {
      // Best-effort permission bit on platforms without POSIX modes.
    }
    return {
      ok: true,
      outDir: outResolved,
      version: packageJson.version,
      fileCount: payloadFiles.length,
      manifestPath: path.join(outResolved, MANIFEST_NAME),
    };
  } catch (error) {
    try {
      if (createdOutDir) {
        fs.rmSync(outResolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } else {
        for (const entryPath of [
          path.join(outResolved, 'payload'),
          path.join(outResolved, MANIFEST_NAME),
          path.join(outResolved, INSTALLER_NAME),
        ]) {
          const stat = lstatMaybe(entryPath);
          if (!stat) continue;
          if (stat.isDirectory() && !stat.isSymbolicLink()) {
            fs.rmSync(entryPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
          } else {
            fs.unlinkSync(entryPath);
          }
        }
      }
    } catch {
      // Preserve the original build failure.
    }
    throw error;
  }
}

function printUsage() {
  process.stdout.write('Usage: node scripts/build-offline-bundle.mjs --out <absolute-new-dir>\n');
}

function runCli(argv) {
  let outDir = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--out') {
      const value = argv[index + 1];
      if (typeof value !== 'string' || value.length === 0) {
        throw fail('OUT_DIR_REQUIRED', '--out requires a directory');
      }
      outDir = value;
      index += 1;
    } else if (arg.startsWith('--out=')) {
      outDir = arg.slice('--out='.length);
      if (outDir.length === 0) throw fail('OUT_DIR_REQUIRED', '--out requires a directory');
    } else if (arg === '--help' || arg === '-h') {
      printUsage();
      return 0;
    } else {
      throw fail('USAGE_ERROR', `unknown argument: ${arg}`);
    }
  }
  if (!outDir) {
    throw fail('OUT_DIR_REQUIRED', '--out <abs-dir> is required');
  }
  const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const result = buildOfflineBundle({ sourceRoot, outDir });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return 0;
}

function isDirect() {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync.native(path.resolve(process.argv[1]));
    const b = fs.realpathSync.native(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

if (isDirect()) {
  try {
    process.exitCode = runCli(process.argv.slice(2));
  } catch (error) {
    const result = {
      ok: false,
      code: error && typeof error.code === 'string' ? error.code : 'BUILD_FAILED',
      detail: error instanceof Error ? error.message : String(error),
    };
    process.stderr.write(`${JSON.stringify(result)}\n`);
    process.exitCode = 1;
  }
}
