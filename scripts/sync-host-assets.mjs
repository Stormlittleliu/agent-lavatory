#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function deriveAgyMcpConfig(sourceContent) {
  const data = JSON.parse(sourceContent);
  const server = data?.mcpServers?.['mcp-agent-lavatory'];
  if (!server || !Array.isArray(server.args)) {
    throw new Error('plugin/.mcp.json: missing mcpServers.mcp-agent-lavatory.args');
  }
  const derived = {
    ...data,
    mcpServers: {
      ...data.mcpServers,
      'mcp-agent-lavatory': {
        ...server,
        args: [...server.args, '--client-root'],
      },
    },
  };
  return normalizeLf(JSON.stringify(derived, null, 2));
}

export const ASSET_SYNC_MAP = [
  {
    source: 'plugin/.mcp.json',
    targets: ['plugin/mcp_config.json'],
    transform: deriveAgyMcpConfig,
  },
];

const RULES_MAX_CHARS = 240;
const HOOK_MAX_LINES = 110;
const HOOK_ALLOWED_RELATIVE_IMPORTS = new Set(['../feature-settings.mjs']);
const README_MAX_LINES = 120;
const README_MAX_BYTES = 7500;
const SHIM_MAX_BYTES = 250;
const STATIC_IMPORT_RE = /^import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const REQUIRE_RE = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const UNSAFE_RESTAURANT_RE = /<script\b|javascript:/i;

function normalizeLf(content) {
  return content.replace(/\r\n/g, '\n').replace(/\n+$/, '\n');
}

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function toPosixRel(root, filePath) {
  return path.relative(root, filePath).split(path.sep).join('/');
}

function stripCode(markdown) {
  return markdown
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '')
    .replace(/`[^`\n]*`/g, '');
}

function checkMcpReadonly(root) {
  const violations = [];
  for (const rel of ['plugin/mcp_config.json', 'plugin/.mcp.json']) {
    const filePath = path.join(root, rel);
    if (!fs.existsSync(filePath)) {
      violations.push(`${rel}: missing`);
      continue;
    }
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      if (raw.includes('LAVATORY_HISTORY')) {
        violations.push(`${rel}: contains LAVATORY_HISTORY`);
      }
      const data = JSON.parse(raw);
      const args = data?.mcpServers?.['mcp-agent-lavatory']?.args;
      if (!Array.isArray(args)) {
        violations.push(`${rel}: missing mcpServers.mcp-agent-lavatory.args`);
        continue;
      }
      const modeIdx = args.indexOf('--mode');
      if (modeIdx === -1 || args[modeIdx + 1] !== 'readonly') {
        violations.push(`${rel}: args must include "--mode", "readonly"`);
      }
    } catch (err) {
      violations.push(`${rel}: invalid JSON (${err.message})`);
    }
  }
  return { ok: violations.length === 0, violations };
}

function checkRulesBudget(root) {
  const rulesPath = path.join(root, 'plugin/rules/AGENTS.md');
  if (!fs.existsSync(rulesPath)) {
    return { ok: false, present: false, length: 0, max: RULES_MAX_CHARS };
  }
  const text = fs.readFileSync(rulesPath, 'utf8');
  const length = text.length;
  return { ok: length <= RULES_MAX_CHARS, present: true, length, max: RULES_MAX_CHARS };
}

function extractImportSpecs(src) {
  const specs = new Set();
  for (const re of [STATIC_IMPORT_RE, DYNAMIC_IMPORT_RE, REQUIRE_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src)) !== null) {
      specs.add(m[1]);
    }
  }
  return [...specs];
}

function checkHookScript(root) {
  const rel = 'plugin/hooks/md-nudge.mjs';
  const filePath = path.join(root, rel);
  if (!fs.existsSync(filePath)) {
    return { ok: false, present: false, lines: 0, max_lines: HOOK_MAX_LINES, violations: [`${rel}: missing`] };
  }
  const src = fs.readFileSync(filePath, 'utf8');
  const lines = src.replace(/\r?\n$/, '').split(/\r?\n/).length;
  const violations = [];
  if (lines > HOOK_MAX_LINES) {
    violations.push(`${rel}: ${lines} lines exceeds max ${HOOK_MAX_LINES}`);
  }
  const badImports = [];
  for (const spec of extractImportSpecs(src)) {
    if (spec.startsWith('node:')) continue;
    if (HOOK_ALLOWED_RELATIVE_IMPORTS.has(spec)) {
      const depPath = path.resolve(path.dirname(filePath), spec);
      if (!fs.existsSync(depPath)) {
        violations.push(`${rel}: allowed relative import "${spec}" missing`);
        continue;
      }
      const depSrc = fs.readFileSync(depPath, 'utf8');
      const depBad = extractImportSpecs(depSrc).filter((depSpec) => !depSpec.startsWith('node:'));
      for (const depSpec of depBad) {
        violations.push(`${rel}: allowed relative import "${spec}" has non-builtin import "${depSpec}"`);
      }
      continue;
    }
    badImports.push(spec);
  }
  for (const spec of badImports) {
    violations.push(`${rel}: non-builtin import "${spec}"`);
  }
  return { ok: violations.length === 0, present: true, lines, max_lines: HOOK_MAX_LINES, violations };
}

function checkHookMatchers(root) {
  const violations = [];
  const specs = [
    {
      rel: 'plugin/hooks.json',
      event: 'PostToolUse',
      expectedCmd: './hooks/md-nudge.mjs',
      pickGroups: (d) => Object.values(d || {}),
    },
    {
      rel: 'plugin/hooks/hooks.json',
      event: 'PreToolUse',
      expectedCmd: '${CLAUDE_PLUGIN_ROOT}/hooks/md-nudge.mjs',
      pickGroups: (d) => (d?.hooks && typeof d.hooks === 'object' ? [d.hooks] : []),
    },
  ];

  for (const { rel, event, expectedCmd, pickGroups } of specs) {
    const filePath = path.join(root, rel);
    if (!fs.existsSync(filePath)) {
      violations.push(`${rel}: missing`);
      continue;
    }
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      if (raw.includes('../src/')) {
        violations.push(`${rel}: must not reference ../src/`);
      }
      const groups = pickGroups(JSON.parse(raw));
      if (!Array.isArray(groups) || groups.length === 0) {
        violations.push(`${rel}: missing ${event} entries`);
        continue;
      }
      const entries = [];
      for (const group of groups) {
        const eventNames = group && typeof group === 'object' ? Object.keys(group) : [];
        if (eventNames.length !== 1 || eventNames[0] !== event) {
          violations.push(`${rel}: must register only ${event} (found ${eventNames.join(', ') || 'none'})`);
          continue;
        }
        if (Array.isArray(group[event])) {
          entries.push(...group[event]);
        }
      }
      if (entries.length === 0) {
        violations.push(`${rel}: missing ${event} entries`);
        continue;
      }
      for (const entry of entries) {
        const matcher = typeof entry?.matcher === 'string' ? entry.matcher.trim() : '';
        if (!matcher || matcher === '*') {
          violations.push(`${rel}: ${event} matcher must be narrowed (not "*")`);
        }
        const hooks = Array.isArray(entry?.hooks) ? entry.hooks : [];
        if (!hooks.some((h) => typeof h?.command === 'string' && h.command.includes(expectedCmd))) {
          violations.push(`${rel}: ${event} must reference ${expectedCmd}`);
        }
      }
    } catch (err) {
      violations.push(`${rel}: invalid JSON (${err.message})`);
    }
  }
  const script = checkHookScript(root);
  if (!script.ok) {
    violations.push(...script.violations);
  }
  return { ok: violations.length === 0, script, violations };
}

function checkDshPatch(root) {
  const rel = 'plugin/dsh-bundle.patch.yml';
  const filePath = path.join(root, rel);
  if (!fs.existsSync(filePath)) {
    return { ok: false, present: false, violations: [`${rel}: missing`] };
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const violations = [];
  if (!raw.includes("'--mode'")) {
    violations.push(`${rel}: must include '--mode'`);
  }
  if (!raw.includes("'readonly'")) {
    violations.push(`${rel}: must include 'readonly'`);
  }
  return { ok: violations.length === 0, present: true, violations };
}

function checkReadmeBudget(root) {
  const readmePath = path.join(root, 'README.md');
  if (!fs.existsSync(readmePath)) {
    return { ok: false, present: false, lines: 0, max_lines: README_MAX_LINES, bytes: 0, max_bytes: README_MAX_BYTES };
  }
  const text = fs.readFileSync(readmePath, 'utf8');
  const lines = text.length === 0 ? 0 : text.replace(/\r?\n$/, '').split(/\r?\n/).length;
  const bytes = fs.statSync(readmePath).size;
  return {
    ok: lines <= README_MAX_LINES && bytes <= README_MAX_BYTES,
    present: true,
    lines,
    max_lines: README_MAX_LINES,
    bytes,
    max_bytes: README_MAX_BYTES,
  };
}

function checkSink(root, { allowStaleSink = false } = {}) {
  const shimPath = path.join(root, '.lavatory/tools/lav.mjs');
  if (!fs.existsSync(shimPath)) {
    return { ok: true, present: false, shim_bytes: null, matched: null };
  }
  const shimBytes = fs.statSync(shimPath).size;
  const internalPath = path.join(root, '.lavatory/.internal/lav-engine.mjs');
  const sourcePath = path.join(root, 'src/core/lav-engine.mjs');
  let matched = false;
  if (fs.existsSync(internalPath) && fs.existsSync(sourcePath)) {
    matched =
      normalizeLf(fs.readFileSync(internalPath, 'utf8')) ===
      normalizeLf(fs.readFileSync(sourcePath, 'utf8'));
  }
  const strictOk = shimBytes <= SHIM_MAX_BYTES && matched;
  return {
    ok: allowStaleSink ? true : strictOk,
    present: true,
    shim_bytes: shimBytes,
    matched,
    ...(allowStaleSink && !strictOk ? { stale_allowed: true } : {}),
  };
}

function checkEngineImports(root) {
  const enginePath = path.join(root, 'src/core/lav-engine.mjs');
  if (!fs.existsSync(enginePath)) {
    return { ok: true, skipped: true, violations: [] };
  }
  const src = fs.readFileSync(enginePath, 'utf8');
  const violations = extractImportSpecs(src).filter((spec) => !spec.startsWith('node:'));
  return { ok: violations.length === 0, skipped: false, violations };
}

function checkRestaurant(root) {
  const restaurantDir = path.join(root, '.restaurant');
  if (!fs.existsSync(restaurantDir)) {
    return { ok: true, present: false, non_md: [], unsafe: [] };
  }
  const files = walkFiles(restaurantDir);
  const nonMd = [];
  const unsafe = [];
  for (const file of files) {
    const rel = toPosixRel(root, file);
    if (!file.toLowerCase().endsWith('.md')) {
      nonMd.push(rel);
      continue;
    }
    const content = fs.readFileSync(file, 'utf8');
    if (UNSAFE_RESTAURANT_RE.test(content)) {
      unsafe.push(rel);
    }
  }
  return { ok: nonMd.length === 0 && unsafe.length === 0, present: true, non_md: nonMd, unsafe };
}

function checkMarkdownLinks(root, { allowMissingRestaurant = false } = {}) {
  const mdFiles = [];
  const readmePath = path.join(root, 'README.md');
  if (fs.existsSync(readmePath)) mdFiles.push(readmePath);
  for (const file of walkFiles(path.join(root, 'docs'))) {
    if (file.toLowerCase().endsWith('.md')) mdFiles.push(file);
  }

  const restaurantDir = path.resolve(root, '.restaurant');
  const broken = [];
  const linkRe = /!?\[[^\]]*\]\(([^)]+)\)/g;

  for (const file of mdFiles) {
    const text = stripCode(fs.readFileSync(file, 'utf8'));
    linkRe.lastIndex = 0;
    let match;
    while ((match = linkRe.exec(text)) !== null) {
      let target = match[1].trim();
      if (!target) continue;
      if (target.startsWith('<') && target.endsWith('>')) {
        target = target.slice(1, -1).trim();
      } else {
        target = target.split(/\s+/)[0];
      }
      if (!target || target.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(target)) {
        continue;
      }
      const cleanPath = target.split('#')[0].split('?')[0];
      if (!cleanPath) continue;
      let decoded = cleanPath;
      try {
        decoded = decodeURIComponent(cleanPath);
      } catch {
        // Keep raw path if percent-decoding fails.
      }
      const resolved = path.resolve(path.dirname(file), decoded);
      if (allowMissingRestaurant && (resolved === restaurantDir || resolved.startsWith(`${restaurantDir}${path.sep}`))) {
        continue;
      }
      if (!fs.existsSync(resolved)) {
        broken.push({ file: toPosixRel(root, file), target });
      }
    }
  }

  return { ok: broken.length === 0, checked: mdFiles.length, broken };
}

export function syncHostAssets({
  root = DEFAULT_ROOT,
  write = false,
  allowMissingRestaurant = false,
  allowStaleSink = false,
} = {}) {
  const drifted = [];
  const updated = [];
  const envViolations = [];

  for (const group of ASSET_SYNC_MAP) {
    const sourcePath = path.join(root, group.source);
    const sourceContent = normalizeLf(fs.readFileSync(sourcePath, 'utf8'));
    if (sourceContent.includes('LAVATORY_HISTORY')) {
      envViolations.push(group.source);
    }
    const expectedContent = group.transform ? group.transform(sourceContent) : sourceContent;

    for (const targetRel of group.targets) {
      const targetPath = path.join(root, targetRel);
      let current = null;
      if (fs.existsSync(targetPath)) {
        current = fs.readFileSync(targetPath, 'utf8');
      }
      if (current !== expectedContent) {
        if (write) {
          fs.mkdirSync(path.dirname(targetPath), { recursive: true });
          fs.writeFileSync(targetPath, expectedContent, 'utf8');
          updated.push(targetRel);
        } else {
          drifted.push({ source: group.source, target: targetRel });
        }
      } else if (current && current.includes('LAVATORY_HISTORY')) {
        envViolations.push(targetRel);
      }
    }
  }

  const mcp = checkMcpReadonly(root);
  const rules = checkRulesBudget(root);
  const hooks = checkHookMatchers(root);
  const dsh = checkDshPatch(root);
  const readme = checkReadmeBudget(root);
  const sink = checkSink(root, { allowStaleSink });
  const engine = checkEngineImports(root);
  const restaurant = checkRestaurant(root);
  const links = checkMarkdownLinks(root, {
    allowMissingRestaurant: allowMissingRestaurant && !restaurant.present,
  });

  const assetsOk = (write ? true : drifted.length === 0) && envViolations.length === 0;
  return {
    ok: assetsOk && mcp.ok && rules.ok && hooks.ok && dsh.ok && readme.ok && sink.ok && engine.ok && restaurant.ok && links.ok,
    drifted,
    updated,
    env_violations: envViolations,
    mcp,
    rules,
    hooks,
    dsh,
    readme,
    sink,
    engine,
    restaurant,
    links,
  };
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync.native(path.resolve(process.argv[1])) ===
      fs.realpathSync.native(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const args = process.argv.slice(2);
  let mode = '--check';
  let allowMissingRestaurant = false;
  let allowStaleSink = false;
  let invalid = false;

  for (const arg of args) {
    if (arg === '--check' || arg === '--write' || arg === '--fix') {
      mode = arg === '--check' ? '--check' : '--write';
    } else if (arg === '--allow-missing-restaurant') {
      allowMissingRestaurant = true;
    } else if (arg === '--allow-stale-sink') {
      allowStaleSink = true;
    } else {
      invalid = true;
    }
  }

  if (invalid) {
    process.stderr.write(
      'Usage: node scripts/sync-host-assets.mjs [--check|--write|--fix] [--allow-missing-restaurant] [--allow-stale-sink]\n',
    );
    process.exitCode = 1;
  } else {
    const res = syncHostAssets({ write: mode === '--write', allowMissingRestaurant, allowStaleSink });
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    if (!res.ok) {
      process.exitCode = 1;
    }
  }
}
