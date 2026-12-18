#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const ASSET_SYNC_MAP = [
  {
    source: 'rules/AGENTS.md',
    targets: [
      'antigravity/rules/AGENTS.md',
      'codex/AGENTS.md',
      'claude/CLAUDE.md',
    ],
  },
  {
    source: 'skills/lavatory-workflow/SKILL.md',
    targets: [
      'antigravity/skills/lavatory-workflow/SKILL.md',
      'codex/skills/lavatory-workflow/SKILL.md',
      'claude/skills/lavatory-workflow/SKILL.md',
    ],
  },
  {
    source: 'assets/logo.svg',
    targets: ['antigravity/assets/logo.svg'],
  },
  {
    source: 'plugin.json',
    targets: ['antigravity/plugin.json'],
  },
  {
    source: 'mcp_config.json',
    targets: ['.mcp.json'],
  },
];

function normalizeLf(content) {
  return content.replace(/\r\n/g, '\n').replace(/\n+$/, '\n');
}

export function syncHostAssets({ root = DEFAULT_ROOT, write = false } = {}) {
  const drifted = [];
  const updated = [];

  for (const group of ASSET_SYNC_MAP) {
    const sourcePath = path.join(root, group.source);
    const sourceContent = normalizeLf(fs.readFileSync(sourcePath, 'utf8'));

    for (const targetRel of group.targets) {
      const targetPath = path.join(root, targetRel);
      let current = null;
      if (fs.existsSync(targetPath)) {
        current = fs.readFileSync(targetPath, 'utf8');
      }
      if (current !== sourceContent) {
        if (write) {
          fs.mkdirSync(path.dirname(targetPath), { recursive: true });
          fs.writeFileSync(targetPath, sourceContent, 'utf8');
          updated.push(targetRel);
        } else {
          drifted.push({ source: group.source, target: targetRel });
        }
      }
    }
  }

  return {
    ok: write ? true : drifted.length === 0,
    drifted,
    updated,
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
  const mode = args[0] ?? '--check';
  if (args.length > 1 || (mode !== '--check' && mode !== '--write')) {
    process.stderr.write('Usage: node scripts/sync-host-assets.mjs [--check|--write]\n');
    process.exitCode = 1;
  } else {
    const res = syncHostAssets({ write: mode === '--write' });
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    if (!res.ok) {
      process.exitCode = 1;
    }
  }
}
