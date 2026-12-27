import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const LAV_RULE_PATH = path.join(REPO_ROOT, 'plugin', 'rules', 'AGENTS.md');

export function isCellAllowed(builderSpec, consumerSpec, explicitCells = null) {
  if (Array.isArray(explicitCells) && explicitCells.length > 0) {
    return explicitCells.some(
      (c) => c.builderId === builderSpec.id && c.consumerId === consumerSpec.id,
    );
  }
  if (Array.isArray(consumerSpec.compatibleBuilders) && consumerSpec.compatibleBuilders.length > 0) {
    if (!consumerSpec.compatibleBuilders.includes(builderSpec.id)) return false;
  }
  if (Array.isArray(builderSpec.compatibleConsumers) && builderSpec.compatibleConsumers.length > 0) {
    if (!builderSpec.compatibleConsumers.includes(consumerSpec.id)) return false;
  }
  return true;
}

function safeWriteRuleFile(workspaceDir, relDest, content) {
  const target = path.join(workspaceDir, relDest);
  if (fs.existsSync(target)) {
    // Do NOT pollute a foreign AGENTS.md when .lavatory/ is absent!
    const hasLavatory = fs.existsSync(path.join(workspaceDir, '.lavatory'));
    if (!hasLavatory && path.basename(relDest).toLowerCase() === 'agents.md') {
      return;
    }
    const existing = fs.readFileSync(target, 'utf8');
    if (!existing.includes(content.trim())) {
      fs.writeFileSync(target, `${existing.trimEnd()}\n\n${content.trim()}\n`, 'utf8');
    }
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${content.trim()}\n`, 'utf8');
}

export function applyConsumer({ consumerSpec, workspaceDir, snapshotMeta = null, task, suite = {}, writeWorkspace = true }) {
  if (!consumerSpec || !consumerSpec.id) {
    throw new Error('consumerSpec.id is required');
  }
  const kind = consumerSpec.kind || 'bare';
  const injectMode = consumerSpec.injectMode || 'agents-md';
  const offlineRule =
    suite.offlineRule ||
    'STRICT OFFLINE RULE: Do NOT use web_search, web_fetch, curl, or any network call. Work strictly inside the workspace.';
  const parts = [];
  const permission = consumerSpec.permission || 'workspace-write';
  const profileName = consumerSpec.profileName || (kind === 'dsh-plugin' ? `bench-${consumerSpec.id}` : 'bench-bare');
  const extraPatches = Array.isArray(consumerSpec.extraPatches) ? [...consumerSpec.extraPatches] : [];
  const plugins = Array.isArray(consumerSpec.plugins) ? consumerSpec.plugins : [];
  const expectedPluginIds = Array.isArray(consumerSpec.expectedPluginIds) ? consumerSpec.expectedPluginIds : [];
  const forbiddenPluginIds = Array.isArray(consumerSpec.forbiddenPluginIds)
    ? consumerSpec.forbiddenPluginIds
    : (kind === 'bare' || kind === 'agents-md-auto' ? ['mcp-agent-lavatory', 'mcp-agent-lavatory-mcp'] : []);

  if (kind === 'bare') {
    // Zero injection — observe unmodified agent reaction to the column snapshot
  } else if (kind === 'agents-md-auto') {
    // Leave snapshot AGENTS.md untouched; rely on host native AGENTS.md loading
  } else if (kind === 'dsh-plugin') {
    // Real plugin installed into an isolated official DSH profile.
    if (consumerSpec.ruleFile && injectMode === 'agents-md' && writeWorkspace) {
      const ruleText = fs.readFileSync(path.resolve(consumerSpec.ruleFile), 'utf8').trim();
      safeWriteRuleFile(workspaceDir, 'AGENTS.md', ruleText);
    } else if (consumerSpec.ruleFile && injectMode === 'prompt') {
      parts.push(fs.readFileSync(path.resolve(consumerSpec.ruleFile), 'utf8').trim());
    }
    if (typeof consumerSpec.promptPrefix === 'string' && consumerSpec.promptPrefix.trim()) {
      parts.push(consumerSpec.promptPrefix.trim());
    }
  } else if (kind === 'lav-l1-static') {
    const ruleText = fs.readFileSync(LAV_RULE_PATH, 'utf8').trim();
    // Single-channel injection only (no AGENTS.md + prompt duplication!)
    if (injectMode === 'agents-md') {
      if (writeWorkspace) safeWriteRuleFile(workspaceDir, 'AGENTS.md', ruleText);
    } else {
      parts.push(ruleText);
    }
  } else if (kind === 'lav-l1-exclude') {
    const ruleText = fs.readFileSync(LAV_RULE_PATH, 'utf8').trim();
    const excludeHint =
      'When deepening beyond `.lavatory/HANDOFF.md`, prefer a single call `node .lavatory/tools/lav.mjs read --all --exclude-domain <d>` instead of chaining map + read.';
    const combined = `${ruleText}\n${excludeHint}`;
    if (injectMode === 'agents-md') {
      if (writeWorkspace) safeWriteRuleFile(workspaceDir, 'AGENTS.md', combined);
    } else {
      parts.push(combined);
    }
  } else if (kind === 'external-prompt') {
    if (writeWorkspace && Array.isArray(consumerSpec.injectFiles)) {
      for (const mapping of consumerSpec.injectFiles) {
        if (!mapping?.src || !mapping?.dest) continue;
        const dst = path.join(workspaceDir, mapping.dest);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.cpSync(path.resolve(mapping.src), dst, { recursive: true, force: true });
      }
    }
    if (typeof consumerSpec.promptPrefix === 'string' && consumerSpec.promptPrefix.trim()) {
      parts.push(consumerSpec.promptPrefix.trim());
    }
  } else {
    throw new Error(`Unsupported consumer kind "${kind}" for consumer "${consumerSpec.id}"`);
  }

  parts.push(offlineRule);
  parts.push(task.prompt);

  return {
    promptText: parts.join('\n\n'),
    permission,
    profileName,
    plugins,
    expectedPluginIds,
    forbiddenPluginIds,
    extraPatches,
    injectMode,
    consumerMeta: {
      consumerId: consumerSpec.id,
      label: consumerSpec.label || consumerSpec.id,
      version: consumerSpec.version || null,
      kind,
      profileName,
      injectMode,
      snapshotHash: snapshotMeta?.snapshotHash || null,
    },
  };
}
