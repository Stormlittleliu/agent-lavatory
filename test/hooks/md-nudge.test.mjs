import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const HOOK_PATH = path.resolve('plugin/hooks/md-nudge.mjs');
const FORWARDER_PATH = path.resolve('src/hooks/md-nudge.mjs');

function makeTempDir(prefix = 'lav-md-nudge-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runHook(payload, { cwd, hookPath = HOOK_PATH, enabled = true, env } = {}) {
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const childEnv = { ...process.env, ...env };
  if (enabled === true && env?.LAVATORY_MD_NUDGE === undefined) {
    childEnv.LAVATORY_MD_NUDGE = '1';
  } else if (enabled === false) {
    delete childEnv.LAVATORY_MD_NUDGE;
  }
  return spawnSync(process.execPath, [hookPath], {
    input,
    cwd: cwd ?? process.cwd(),
    env: childEnv,
    encoding: 'utf8',
  });
}

function withLavatoryWorkspace(fn) {
  const dir = makeTempDir();
  fs.mkdirSync(path.join(dir, '.lavatory'), { recursive: true });
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('plugin/hooks/md-nudge.mjs has zero external deps, stays within 110 lines, and is stateless', () => {
  const src = fs.readFileSync(HOOK_PATH, 'utf8');
  assert.ok(src.startsWith('#!/usr/bin/env node'), 'Expected node shebang');
  const lineCount = src.replace(/\r?\n$/, '').split(/\r?\n/).length;
  assert.ok(lineCount <= 110, `Expected <= 110 lines, got ${lineCount}`);
  const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.ok(imports.length > 0);
  for (const spec of imports) {
    assert.ok(spec.startsWith('node:'), `Expected node: built-in import, got "${spec}"`);
  }
  assert.equal(src.includes('writeFileSync'), false, 'Hook must not write persistent tracking files');
  assert.equal(src.includes('tmpdir'), false, 'Hook must not touch os.tmpdir()');
  assert.equal(src.includes('createHash'), false, 'Hook must not hash session IDs for disk tracking');
});

test('src/hooks/md-nudge.mjs is a 2-line forwarder to plugin/hooks/md-nudge.mjs', () => {
  const src = fs.readFileSync(FORWARDER_PATH, 'utf8');
  const lines = src.replace(/\r?\n$/, '').split(/\r?\n/);
  assert.equal(lines.length, 2, `Expected 2 lines in forwarder, got ${lines.length}`);
  assert.equal(lines[0], '#!/usr/bin/env node');
  assert.equal(lines[1], "import '../../plugin/hooks/md-nudge.mjs';");

  withLavatoryWorkspace((dir) => {
    const offByDefault = runHook(
      { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'PLAN.md') } },
      { cwd: dir, hookPath: FORWARDER_PATH, enabled: false },
    );
    assert.equal(offByDefault.status, 0);
    assert.equal(offByDefault.stdout, '');

    const nudge = runHook(
      { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'PLAN.md') } },
      { cwd: dir, hookPath: FORWARDER_PATH },
    );
    assert.equal(nudge.status, 0);
    const parsed = JSON.parse(nudge.stdout.trim());
    assert.equal(parsed.hookSpecificOutput?.hookEventName, 'PreToolUse');
    assert.ok(parsed.hookSpecificOutput?.additionalContext?.includes('node .lavatory/tools/lav.mjs jot "<note>"'));

    const allowed = runHook(
      { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'README.md') } },
      { cwd: dir, hookPath: FORWARDER_PATH },
    );
    assert.equal(allowed.status, 0);
    assert.equal(allowed.stdout, '');
  });
});

test('hook is default off and requires explicit LAVATORY_MD_NUDGE=1', () => {
  withLavatoryWorkspace((dir) => {
    const payload = { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'SCRATCH.md') } };
    const agyPayload = {
      hookEventName: 'PreToolUse',
      toolCall: { id: 'call-default-off', name: 'write_file', args: { path: path.join(dir, 'PLAN.md') } },
      cwd: dir,
    };

    const unset = runHook(payload, { cwd: dir, enabled: false });
    assert.equal(unset.status, 0);
    assert.equal(unset.stdout, '');

    const agyUnset = runHook(agyPayload, { cwd: dir, enabled: false });
    assert.equal(agyUnset.status, 0);
    assert.equal(agyUnset.stdout, '');

    for (const val of ['', '0', 'false', 'true', 'yes']) {
      const res = runHook(payload, { cwd: dir, env: { LAVATORY_MD_NUDGE: val } });
      assert.equal(res.status, 0, `Expected exit 0 for LAVATORY_MD_NUDGE=${JSON.stringify(val)}`);
      assert.equal(res.stdout, '', `Expected silent stdout for LAVATORY_MD_NUDGE=${JSON.stringify(val)}`);
    }

    const enabled = runHook(payload, { cwd: dir, env: { LAVATORY_MD_NUDGE: '1' } });
    assert.equal(enabled.status, 0);
    assert.equal(JSON.parse(enabled.stdout.trim()).hookSpecificOutput?.hookEventName, 'PreToolUse');
  });
});

test('formal docs and directories exit 0 silently even when enabled', () => {
  withLavatoryWorkspace((dir) => {
    const allowed = [
      'README.md',
      'README.zh-CN.md',
      'CHANGELOG.md',
      'CONTRIBUTING.md',
      'CODE_OF_CONDUCT.md',
      'LICENSE.md',
      'SECURITY.md',
      'PRIVACY.md',
      'AGENTS.md',
      'CLAUDE.md',
      'ARCHITECTURE.md',
      'DESIGN.md',
      'API.md',
      'SPEC.md',
      'RFC-001.md',
      'ADR-001.md',
      'ROADMAP.md',
      'MIGRATION.md',
      'INSTALL.md',
      'FAQ.md',
      'packages/app/README.md',
      'packages/app/CHANGELOG.md',
      'docs/guide.md',
      'docs/hosts/codex.md',
      'docs/scratch.md',
      'packages/app/docs/PLAN.md',
      'test/fixtures/scratch.md',
      '.github/PULL_REQUEST_TEMPLATE.md',
      '.restaurant/MENU.md',
      '.lavatory/HANDOFF.md',
      'skills/x/SKILL.md',
    ];
    for (const rel of allowed) {
      const res = runHook(
        {
          tool_name: 'write_file',
          cwd: dir,
          tool_input: { Path: path.join(dir, rel) },
        },
        { cwd: dir },
      );
      assert.equal(res.status, 0, `Expected exit 0 for ${rel}`);
      assert.equal(res.stdout, '', `Expected silent stdout for formal doc ${rel}`);
    }
  });
});

test('non-temp markdown files exit 0 silently (conservative narrowing)', () => {
  withLavatoryWorkspace((dir) => {
    const nonTemp = [
      'my-feature.md',
      'onboarding.md',
      'template.md',
      'planning.md',
      'session.md',
      'auth-flow.md',
      'packages/app/overview.md',
    ];
    for (const rel of nonTemp) {
      const res = runHook(
        {
          tool_name: 'write_file',
          cwd: dir,
          tool_input: { Path: path.join(dir, rel) },
        },
        { cwd: dir },
      );
      assert.equal(res.status, 0, `Expected exit 0 for ${rel}`);
      assert.equal(res.stdout, '', `Expected silent stdout for non-temp ${rel}`);
    }
  });
});

test('workspace without .lavatory/ exits 0 silently', () => {
  const dir = makeTempDir('lav-no-ws-');
  try {
    const res = runHook(
      {
        tool_name: 'write_file',
        tool_input: { Path: path.join(dir, 'PLAN.md') },
      },
      { cwd: dir },
    );
    assert.equal(res.status, 0);
    assert.equal(res.stdout, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('target outside .lavatory/ workspace exits 0 silently', () => {
  withLavatoryWorkspace((ws) => {
    const outside = makeTempDir('lav-outside-');
    try {
      const res = runHook(
        {
          tool_name: 'write_file',
          tool_input: { Path: path.join(outside, 'NOTES.md') },
        },
        { cwd: ws },
      );
      assert.equal(res.status, 0);
      assert.equal(res.stdout, '');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

test('non-write tools and non-markdown files exit 0 silently', () => {
  withLavatoryWorkspace((dir) => {
    for (const toolName of ['read_file', 'view_file', 'delete_file', 'grep_search', 'list_dir', 'edit_file']) {
      const res = runHook(
        {
          tool_name: toolName,
          cwd: dir,
          tool_input: { Path: path.join(dir, 'PLAN.md') },
        },
        { cwd: dir },
      );
      assert.equal(res.status, 0);
      assert.equal(res.stdout, '', `Expected silent stdout for ${toolName}`);
    }

    const nonMd = runHook(
      {
        tool_name: 'write_file',
        cwd: dir,
        tool_input: { Path: path.join(dir, 'src/index.mjs') },
      },
      { cwd: dir },
    );
    assert.equal(nonMd.status, 0);
    assert.equal(nonMd.stdout, '');
  });
});

test('highly suspected temp markdown files give brief ignorable nudge across hosts', () => {
  withLavatoryWorkspace((dir) => {
    const cases = [
      {
        label: 'Flat write_file Path PLAN.md',
        payload: { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'PLAN.md') } },
      },
      {
        label: 'Claude src/NOTES.md',
        payload: { tool_name: 'Write', tool_input: { file_path: path.join(dir, 'src/NOTES.md') } },
      },
      {
        label: 'Codex TargetFile SCRATCH.MD',
        payload: { toolName: 'create_file', tool_input: { TargetFile: path.join(dir, 'SCRATCH.MD') } },
      },
      {
        label: 'Generic save path notes.md',
        payload: { name: 'save_file', tool_input: { path: 'NOTES.md' }, cwd: dir },
      },
      {
        label: 'TODO.md',
        payload: { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'TODO.md') } },
      },
      {
        label: 'draft-1.md',
        payload: { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'draft-1.md') } },
      },
      {
        label: 'tmp_debug.md',
        payload: { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'tmp_debug.md') } },
      },
      {
        label: 'HANDOFF.md outside .lavatory',
        payload: { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'HANDOFF.md') } },
      },
      {
        label: 'session-notes.md',
        payload: { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'session-notes.md') } },
      },
      {
        label: 'task_plan.md',
        payload: { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'task_plan.md') } },
      },
      {
        label: 'debug-notes.md',
        payload: { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'debug-notes.md') } },
      },
      {
        label: 'debug_notes.md',
        payload: { tool_name: 'write_file', tool_input: { Path: path.join(dir, 'debug_notes.md') } },
      },
    ];

    for (const { label, payload } of cases) {
      const res = runHook(payload, { cwd: dir });
      assert.equal(res.status, 0, `${label}: must exit 0`);
      const parsed = JSON.parse(res.stdout.trim());
      assert.equal(parsed.hookSpecificOutput?.hookEventName, 'PreToolUse', `${label}: hookEventName`);
      assert.ok(parsed.hookSpecificOutput?.additionalContext?.includes('node .lavatory/tools/lav.mjs jot "<note>"'), `${label}: jot command`);
      assert.ok(parsed.hookSpecificOutput?.additionalContext?.includes('one-line plain note'), `${label}: plain note wording`);
      assert.ok(parsed.systemMessage?.includes('ignore'), `${label}: ignorable wording`);
      assert.equal('decision' in parsed, false, `${label}: must never block`);
      assert.equal('overwrite' in parsed, false, `${label}: must never overwrite`);
    }
  });
});

test('malformed or empty stdin exits 0 silently', () => {
  for (const raw of ['', '   ', '{not-json']) {
    const res = runHook(raw);
    assert.equal(res.status, 0);
    assert.equal(res.stdout, '');
  }
});

test('stateless hook never creates persistent cooldown files in os.tmpdir()', () => {
  withLavatoryWorkspace((dir) => {
    const sid = `stateless-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const legacyMarker = path.join(
      os.tmpdir(),
      `lav-nudge-${createHash('sha256').update(`${path.resolve(dir)}\0${sid}`).digest('hex').slice(0, 16)}.flag`,
    );

    const res = runHook(
      { tool_name: 'write_file', session_id: sid, tool_input: { Path: path.join(dir, 'PLAN.md') } },
      { cwd: dir },
    );
    assert.equal(res.status, 0);
    assert.equal(JSON.parse(res.stdout.trim()).hookSpecificOutput?.hookEventName, 'PreToolUse');
    assert.equal(fs.existsSync(legacyMarker), false, 'Must not write flag file to os.tmpdir()');
  });
});

test('AGY nested PreToolUse protocol handles silent formal/non-temp docs and reason-only temp nudge', () => {
  withLavatoryWorkspace((dir) => {
    const conv = `agy-conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const readmeRes = runHook(
      {
        hookEventName: 'PreToolUse',
        toolCall: { id: 'call-readme', name: 'write_file', args: { path: path.join(dir, 'README.md') } },
        cwd: dir,
        conversationId: conv,
      },
      { cwd: dir },
    );
    assert.equal(readmeRes.status, 0);
    assert.equal(readmeRes.stdout, '');

    const docsRes = runHook(
      {
        hookEventName: 'PreToolUse',
        toolCall: { id: 'call-docs', name: 'write_file', args: { path: path.join(dir, 'docs', 'scratch.md') } },
        cwd: dir,
        conversationId: conv,
      },
      { cwd: dir },
    );
    assert.equal(docsRes.status, 0);
    assert.equal(docsRes.stdout, '');

    const nonTempRes = runHook(
      {
        hookEventName: 'PreToolUse',
        toolCall: { id: 'call-feature', name: 'write_file', args: { path: path.join(dir, 'my-feature.md') } },
        cwd: dir,
        conversationId: conv,
      },
      { cwd: dir },
    );
    assert.equal(nonTempRes.status, 0);
    assert.equal(nonTempRes.stdout, '');

    const scratchRes = runHook(
      {
        hookEventName: 'PreToolUse',
        toolCall: { id: 'call-scratch', name: 'write_file', args: { path: path.join(dir, 'scratch.md') } },
        cwd: dir,
        conversationId: conv,
      },
      { cwd: dir },
    );
    assert.equal(scratchRes.status, 0);
    const scratchParsed = JSON.parse(scratchRes.stdout.trim());
    assert.equal(typeof scratchParsed.reason, 'string');
    assert.ok(scratchParsed.reason.includes('node .lavatory/tools/lav.mjs jot "<note>"'));
    assert.ok(scratchParsed.reason.includes('one-line plain note'));
    assert.ok(scratchParsed.reason.includes('ignore'));
    assert.equal('decision' in scratchParsed, false, 'AGY output must not include decision');
    assert.equal('overwrite' in scratchParsed, false, 'AGY output must not include overwrite');

    const filePathRes = runHook(
      {
        hookEventName: 'PreToolUse',
        toolCall: { id: 'call-filepath', name: 'write_file', args: { filePath: path.join(dir, 'PLAN.md') } },
        cwd: dir,
        conversationId: conv,
      },
      { cwd: dir },
    );
    assert.equal(filePathRes.status, 0);
    const filePathParsed = JSON.parse(filePathRes.stdout.trim());
    assert.ok(filePathParsed.reason.includes('node .lavatory/tools/lav.mjs jot "<note>"'));
    assert.equal('decision' in filePathParsed, false);
    assert.equal('overwrite' in filePathParsed, false);
  });
});

test('cross-project writes exit 0 silently (no cross-project nudging)', () => {
  withLavatoryWorkspace((wsA) => {
    withLavatoryWorkspace((wsB) => {
      const unknown = makeTempDir('lav-unknown-');
      try {
        const flat = runHook(
          { tool_name: 'write_file', cwd: wsA, tool_input: { Path: path.join(wsB, 'PLAN.md') } },
          { cwd: wsA },
        );
        assert.equal(flat.status, 0);
        assert.equal(flat.stdout, '');

        const nested = runHook(
          {
            hookEventName: 'PreToolUse',
            toolCall: { id: 'call-cross', name: 'write_file', args: { path: path.join(wsB, 'NOTES.md') } },
            cwd: wsA,
          },
          { cwd: wsA },
        );
        assert.equal(nested.status, 0);
        assert.equal(nested.stdout, '');

        const unknownCwd = runHook(
          { tool_name: 'write_file', cwd: unknown, tool_input: { Path: path.join(wsB, 'PLAN.md') } },
          { cwd: unknown },
        );
        assert.equal(unknownCwd.status, 0);
        assert.equal(unknownCwd.stdout, '');

        const outsideTarget = runHook(
          { tool_name: 'write_file', cwd: wsA, tool_input: { Path: path.join(unknown, 'SCRATCH.md') } },
          { cwd: wsA },
        );
        assert.equal(outsideTarget.status, 0);
        assert.equal(outsideTarget.stdout, '');
      } finally {
        fs.rmSync(unknown, { recursive: true, force: true });
      }
    });
  });
});

test('same-project nested subdir cwd uses placeholder CLI command without interpolating path', () => {
  withLavatoryWorkspace((ws) => {
    const sub = path.join(ws, 'packages', 'app');
    fs.mkdirSync(sub, { recursive: true });

    const relTarget = runHook(
      { tool_name: 'write_file', cwd: sub, tool_input: { path: 'NOTES.md' } },
      { cwd: sub },
    );
    assert.equal(relTarget.status, 0);
    const relParsed = JSON.parse(relTarget.stdout.trim());
    assert.ok(relParsed.hookSpecificOutput.additionalContext.includes('lavatory jot --workspace <project-root> "<note>"'));
    assert.equal(relParsed.hookSpecificOutput.additionalContext.includes(path.resolve(ws)), false);

    const absTarget = runHook(
      {
        hookEventName: 'PreToolUse',
        toolCall: { id: 'call-sub', name: 'write_file', args: { filePath: path.join(ws, 'PLAN.md') } },
        cwd: sub,
      },
      { cwd: sub },
    );
    assert.equal(absTarget.status, 0);
    const absParsed = JSON.parse(absTarget.stdout.trim());
    assert.ok(absParsed.reason.includes('lavatory jot --workspace <project-root> "<note>"'));
    assert.equal(absParsed.reason.includes(path.resolve(ws)), false);
  });
});

test('nested git repo or worktree without .lavatory stops upward search and exits 0 silently', () => {
  withLavatoryWorkspace((ws) => {
    const child = path.join(ws, 'vendor', 'repo');
    fs.mkdirSync(path.join(child, '.git'), { recursive: true });
    fs.mkdirSync(path.join(child, 'src'), { recursive: true });

    const repoRes = runHook(
      { tool_name: 'write_file', cwd: child, tool_input: { Path: path.join(child, 'src', 'NOTES.md') } },
      { cwd: child },
    );
    assert.equal(repoRes.status, 0);
    assert.equal(repoRes.stdout, '');

    const worktree = path.join(ws, 'worktree');
    fs.mkdirSync(worktree, { recursive: true });
    fs.writeFileSync(path.join(worktree, '.git'), 'gitdir: ../.git/worktrees/worktree\n');

    const wtRes = runHook(
      { tool_name: 'write_file', cwd: worktree, tool_input: { Path: path.join(worktree, 'PLAN.md') } },
      { cwd: worktree },
    );
    assert.equal(wtRes.status, 0);
    assert.equal(wtRes.stdout, '');
  });
});

test('project root with spaces preserves same-root relative nudge and safe subdir placeholder nudge', () => {
  const base = makeTempDir('lav-spaces-');
  const spacedWs = path.join(base, 'my project B');
  const spacedSub = path.join(spacedWs, 'nested dir');
  fs.mkdirSync(path.join(spacedWs, '.lavatory'), { recursive: true });
  fs.mkdirSync(spacedSub, { recursive: true });
  try {
    const fromSub = runHook(
      { tool_name: 'write_file', cwd: spacedSub, tool_input: { Path: path.join(spacedWs, 'SCRATCH.md') } },
      { cwd: spacedSub },
    );
    assert.equal(fromSub.status, 0);
    const fromSubParsed = JSON.parse(fromSub.stdout.trim());
    assert.ok(fromSubParsed.hookSpecificOutput.additionalContext.includes('lavatory jot --workspace <project-root> "<note>"'));

    const fromRoot = runHook(
      { tool_name: 'write_file', cwd: spacedWs, tool_input: { Path: path.join(spacedWs, 'SCRATCH.md') } },
      { cwd: spacedWs },
    );
    assert.equal(fromRoot.status, 0);
    const fromRootParsed = JSON.parse(fromRoot.stdout.trim());
    assert.ok(fromRootParsed.hookSpecificOutput?.additionalContext?.includes('node .lavatory/tools/lav.mjs jot "<note>"'));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('symlink and relative cross-directory targets do not cross project or formal doc boundaries', () => {
  withLavatoryWorkspace((wsA) => {
    withLavatoryWorkspace((wsB) => {
      const outside = makeTempDir('lav-sym-outside-');
      const wsBSub = path.join(wsB, 'sub');
      const wsADocs = path.join(wsA, 'docs');
      fs.mkdirSync(wsBSub, { recursive: true });
      fs.mkdirSync(wsADocs, { recursive: true });
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      try {
        const relCross = runHook(
          { tool_name: 'write_file', cwd: wsA, tool_input: { path: path.relative(wsA, path.join(wsB, 'PLAN.md')) } },
          { cwd: wsA },
        );
        assert.equal(relCross.status, 0);
        assert.equal(relCross.stdout, '');

        const linkToBSub = path.join(wsA, 'link-to-b-sub');
        const linkToOutside = path.join(wsA, 'link-to-outside');
        const linkToDocs = path.join(wsA, 'link-to-docs');
        fs.symlinkSync(wsBSub, linkToBSub, linkType);
        fs.symlinkSync(outside, linkToOutside, linkType);
        fs.symlinkSync(wsADocs, linkToDocs, linkType);

        const crossSubRes = runHook(
          { tool_name: 'write_file', cwd: wsA, tool_input: { Path: path.join(linkToBSub, 'debug-notes.md') } },
          { cwd: wsA },
        );
        assert.equal(crossSubRes.status, 0);
        assert.equal(crossSubRes.stdout, '', 'Symlink into another project subdir must stay silent');

        const outsideRes = runHook(
          { tool_name: 'write_file', cwd: wsA, tool_input: { Path: path.join(linkToOutside, 'PLAN.md') } },
          { cwd: wsA },
        );
        assert.equal(outsideRes.status, 0);
        assert.equal(outsideRes.stdout, '', 'Symlink outside workspace must stay silent');

        const formalRes = runHook(
          { tool_name: 'write_file', cwd: wsA, tool_input: { Path: path.join(linkToDocs, 'PLAN.md') } },
          { cwd: wsA },
        );
        assert.equal(formalRes.status, 0);
        assert.equal(formalRes.stdout, '', 'Symlink into formal docs dir must stay silent');
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });
  });
});

test('both hosts emit identical nudge text and leak no raw content, paths, or metadata', () => {
  withLavatoryWorkspace((ws) => {
    const sub = path.join(ws, 'packages', 'app');
    fs.mkdirSync(sub, { recursive: true });
    const secretContent = 'SECRET_BODY_CANARY_9f3c2a';
    const secretMeta = 'SECRET_META_CANARY_7b1e4d';
    const targetName = 'debug-notes-xyz987.md';
    const targetPath = path.join(ws, targetName);

    for (const [label, cwd] of [['same-root', ws], ['nested-subdir', sub]]) {
      const flatRes = runHook(
        {
          tool_name: 'Write',
          session_id: secretMeta,
          cwd,
          tool_input: { file_path: targetPath, content: secretContent, Content: secretContent },
        },
        { cwd },
      );
      const agyRes = runHook(
        {
          hookEventName: 'PreToolUse',
          conversationId: secretMeta,
          cwd,
          toolCall: { id: secretMeta, name: 'write_file', args: { filePath: targetPath, content: secretContent } },
        },
        { cwd },
      );
      assert.equal(flatRes.status, 0, `${label}: flat exit 0`);
      assert.equal(agyRes.status, 0, `${label}: agy exit 0`);

      const flatParsed = JSON.parse(flatRes.stdout.trim());
      const agyParsed = JSON.parse(agyRes.stdout.trim());
      const flatMsg = flatParsed.hookSpecificOutput?.additionalContext;
      assert.equal(flatParsed.systemMessage, flatMsg, `${label}: flat systemMessage matches additionalContext`);
      assert.equal(agyParsed.reason, flatMsg, `${label}: AGY reason matches Claude/flat additionalContext`);
      assert.equal('decision' in agyParsed, false, `${label}: AGY must not block`);
      assert.equal('overwrite' in agyParsed, false, `${label}: AGY must not overwrite`);
      assert.equal('decision' in flatParsed, false, `${label}: flat must not block`);
      assert.equal('overwrite' in flatParsed, false, `${label}: flat must not overwrite`);

      for (const [host, out] of [['flat', flatRes.stdout], ['agy', agyRes.stdout]]) {
        assert.equal(out.includes(secretContent), false, `${label}/${host}: must not leak file content`);
        assert.equal(out.includes(secretMeta), false, `${label}/${host}: must not leak session/call id`);
        assert.equal(out.includes(targetName), false, `${label}/${host}: must not leak target filename`);
        assert.equal(out.includes(path.resolve(ws)), false, `${label}/${host}: must not leak workspace path`);
      }
    }
  });
});

test('symlink or non-directory .lavatory stops upward search and exits 0 silently', () => {
  withLavatoryWorkspace((outerWs) => {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    const fakeTarget = makeTempDir('lav-real-dir-');
    try {
      const symChild = path.join(outerWs, 'sym-child');
      fs.mkdirSync(symChild, { recursive: true });
      fs.symlinkSync(fakeTarget, path.join(symChild, '.lavatory'), linkType);

      const symRes = runHook(
        { tool_name: 'write_file', cwd: symChild, tool_input: { Path: path.join(symChild, 'PLAN.md') } },
        { cwd: symChild },
      );
      assert.equal(symRes.status, 0);
      assert.equal(symRes.stdout, '', 'Symlink .lavatory must stop upward search and stay silent');

      const fileChild = path.join(outerWs, 'file-child');
      fs.mkdirSync(fileChild, { recursive: true });
      fs.writeFileSync(path.join(fileChild, '.lavatory'), 'not a directory\n');

      const fileRes = runHook(
        { tool_name: 'write_file', cwd: fileChild, tool_input: { Path: path.join(fileChild, 'NOTES.md') } },
        { cwd: fileChild },
      );
      assert.equal(fileRes.status, 0);
      assert.equal(fileRes.stdout, '', 'Non-directory .lavatory must stop upward search and stay silent');

      const nestedUnderFile = path.join(fileChild, 'deep');
      fs.mkdirSync(nestedUnderFile, { recursive: true });
      const nestedRes = runHook(
        { tool_name: 'write_file', cwd: nestedUnderFile, tool_input: { Path: path.join(nestedUnderFile, 'SCRATCH.md') } },
        { cwd: nestedUnderFile },
      );
      assert.equal(nestedRes.status, 0);
      assert.equal(nestedRes.stdout, '', 'Nested dir under non-directory .lavatory must stop upward search and stay silent');
    } finally {
      fs.rmSync(fakeTarget, { recursive: true, force: true });
    }
  });
});

test('non-PreToolUse hook_event_name/hookEventName and lavatory self-tools exit 0 silently', () => {
  withLavatoryWorkspace((dir) => {
    for (const [label, extra] of [
      ['snake PostToolUse', { hook_event_name: 'PostToolUse' }],
      ['snake SessionStart', { hook_event_name: 'SessionStart' }],
      ['snake empty string', { hook_event_name: '' }],
      ['snake null', { hook_event_name: null }],
      ['camel PostToolUse', { hookEventName: 'PostToolUse' }],
      ['camel Notification', { hookEventName: 'Notification' }],
    ]) {
      const res = runHook(
        { ...extra, tool_name: 'write_file', cwd: dir, tool_input: { Path: path.join(dir, 'PLAN.md') } },
        { cwd: dir },
      );
      assert.equal(res.status, 0, `${label}: must exit 0`);
      assert.equal(res.stdout, '', `${label}: must stay silent`);
    }

    const snakeOk = runHook(
      { hook_event_name: 'PreToolUse', tool_name: 'write_file', cwd: dir, tool_input: { Path: path.join(dir, 'PLAN.md') } },
      { cwd: dir },
    );
    assert.equal(snakeOk.status, 0);
    assert.equal(JSON.parse(snakeOk.stdout.trim()).hookSpecificOutput?.hookEventName, 'PreToolUse');

    for (const toolName of ['mcp__lavatory__write', 'lavatory_create_note', 'LavatorySave', 'write_lavatory_card']) {
      const flatRes = runHook(
        { tool_name: toolName, cwd: dir, tool_input: { Path: path.join(dir, 'PLAN.md') } },
        { cwd: dir },
      );
      assert.equal(flatRes.status, 0, `${toolName}: flat exit 0`);
      assert.equal(flatRes.stdout, '', `${toolName}: flat must stay silent`);

      const agyRes = runHook(
        {
          hookEventName: 'PreToolUse',
          cwd: dir,
          toolCall: { id: 'call-self', name: toolName, args: { path: path.join(dir, 'NOTES.md') } },
        },
        { cwd: dir },
      );
      assert.equal(agyRes.status, 0, `${toolName}: agy exit 0`);
      assert.equal(agyRes.stdout, '', `${toolName}: agy must stay silent`);
    }
  });
});

test('Codex apply_patch PreToolUse only nudges single-target Add File temp markdown patches', () => {
  withLavatoryWorkspace((dir) => {
    const lfPatch = '*** Begin Patch\n*** Add File: PLAN.md\n+draft line\n*** End Patch';
    const lfRes = runHook(
      { hook_event_name: 'PreToolUse', tool_name: 'apply_patch', cwd: dir, tool_input: { command: lfPatch } },
      { cwd: dir },
    );
    assert.equal(lfRes.status, 0);
    const lfParsed = JSON.parse(lfRes.stdout.trim());
    assert.equal(lfParsed.hookSpecificOutput?.hookEventName, 'PreToolUse');
    assert.ok(lfParsed.hookSpecificOutput?.additionalContext?.includes('node .lavatory/tools/lav.mjs jot "<note>"'));
    assert.equal(lfParsed.systemMessage, lfParsed.hookSpecificOutput.additionalContext);
    assert.equal('decision' in lfParsed, false);
    assert.equal('overwrite' in lfParsed, false);

    const crlfPatch = '*** Begin Patch\r\n*** Add File: NOTES.md\r\n+line 1\r\n+line 2\r\n*** End Patch\r\n';
    const crlfRes = runHook(
      { hook_event_name: 'PreToolUse', tool_name: 'apply_patch', cwd: dir, tool_input: { command: crlfPatch } },
      { cwd: dir },
    );
    assert.equal(crlfRes.status, 0);
    const crlfParsed = JSON.parse(crlfRes.stdout.trim());
    assert.equal(crlfParsed.hookSpecificOutput?.hookEventName, 'PreToolUse');
    assert.ok(crlfParsed.hookSpecificOutput?.additionalContext?.includes('node .lavatory/tools/lav.mjs jot "<note>"'));

    const offByDefault = runHook(
      { hook_event_name: 'PreToolUse', tool_name: 'apply_patch', cwd: dir, tool_input: { command: lfPatch } },
      { cwd: dir, enabled: false },
    );
    assert.equal(offByDefault.status, 0);
    assert.equal(offByDefault.stdout, '');

    const ignoredCases = [
      ['multi-file Add File', '*** Begin Patch\n*** Add File: PLAN.md\n+a\n*** Add File: NOTES.md\n+b\n*** End Patch'],
      ['formal README.md', '*** Begin Patch\n*** Add File: README.md\n+# Readme\n*** End Patch'],
      ['formal docs/PLAN.md', '*** Begin Patch\n*** Add File: docs/PLAN.md\n+plan\n*** End Patch'],
      ['update file', '*** Begin Patch\n*** Update File: PLAN.md\n@@\n-old\n+new\n*** End Patch'],
      ['delete file', '*** Begin Patch\n*** Delete File: PLAN.md\n*** End Patch'],
      ['move file', '*** Begin Patch\n*** Add File: PLAN.md\n+a\n*** Move to: NOTES.md\n*** End Patch'],
      ['forged header in update body', '*** Begin Patch\n*** Update File: src/app.mjs\n@@\n+*** Begin Patch\n+*** Add File: PLAN.md\n+*** End Patch\n*** End Patch'],
      ['forged header in non-md Add File body', '*** Begin Patch\n*** Add File: src/app.mjs\n+*** Begin Patch\n+*** Add File: PLAN.md\n+*** End Patch\n*** End Patch'],
      ['shell-wrapped apply_patch', "apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: PLAN.md\n+a\n*** End Patch\nEOF"],
    ];

    for (const [label, command] of ignoredCases) {
      const res = runHook(
        { hook_event_name: 'PreToolUse', tool_name: 'apply_patch', cwd: dir, tool_input: { command } },
        { cwd: dir },
      );
      assert.equal(res.status, 0, `${label}: must exit 0`);
      assert.equal(res.stdout, '', `${label}: must stay silent`);
    }
  });
});

test('plugin/hooks.json configures AGY PostToolUse with original matcher and command', () => {
  const cfg = JSON.parse(fs.readFileSync(path.resolve('plugin/hooks.json'), 'utf8'));
  const entry = cfg['mcp-agent-lavatory-md-nudge'];
  assert.equal('PreToolUse' in entry, false);
  assert.equal(entry.PostToolUse?.length, 1);
  assert.equal(entry.PostToolUse[0].matcher, 'write_to_file|write_file|create_file|save_file');
  assert.equal(entry.PostToolUse[0].hooks?.[0]?.command, 'node ./hooks/md-nudge.mjs');
});

test('AGY PostToolUse emits overwriteResult on successful temp write and stays silent on duplicates', () => {
  withLavatoryWorkspace((ws) => {
    const sub = path.join(ws, 'packages', 'app');
    fs.mkdirSync(sub, { recursive: true });
    const rawResult = '  Wrote file\n';
    let lastMsg = '';

    for (const toolName of ['write_to_file', 'write_file', 'create_file', 'save_file']) {
      const res = runHook(
        {
          hookEventName: 'PostToolUse',
          toolCall: { id: `call-${toolName}`, name: toolName, args: { path: path.join(ws, 'PLAN.md') } },
          result: rawResult,
          cwd: ws,
        },
        { cwd: ws },
      );
      assert.equal(res.status, 0, `${toolName}: exit 0`);
      const parsed = JSON.parse(res.stdout.trim());
      assert.deepEqual(Object.keys(parsed), ['overwriteResult'], `${toolName}: only overwriteResult`);
      assert.ok(parsed.overwriteResult.startsWith(`${rawResult}\n`), `${toolName}: preserves original result verbatim`);
      const msg = parsed.overwriteResult.slice(rawResult.length + 1);
      assert.ok(msg.includes('node .lavatory/tools/lav.mjs jot "<note>"'));
      lastMsg = msg;
    }

    const subRes = runHook(
      {
        hookEventName: 'PostToolUse',
        toolCall: { id: 'call-sub-post', name: 'write_file', args: { filePath: path.join(ws, 'NOTES.md') } },
        result: 'ok',
        cwd: sub,
      },
      { cwd: sub },
    );
    assert.equal(subRes.status, 0);
    const subParsed = JSON.parse(subRes.stdout.trim());
    assert.ok(subParsed.overwriteResult.includes('lavatory jot --workspace <project-root> "<note>"'));

    const dupRes = runHook(
      {
        hookEventName: 'PostToolUse',
        toolCall: { id: 'call-dup', name: 'write_file', args: { path: path.join(ws, 'PLAN.md') } },
        result: `${rawResult}\n${lastMsg}`,
        cwd: ws,
      },
      { cwd: ws },
    );
    assert.equal(dupRes.status, 0);
    assert.equal(dupRes.stdout, '', 'Duplicate nudge must stay silent');
  });
});

test('AGY PostToolUse stays silent on failure, non-string, disabled, formal, cross-project, and forged events', () => {
  withLavatoryWorkspace((wsA) => {
    withLavatoryWorkspace((wsB) => {
      const base = (overrides = {}) => ({
        hookEventName: 'PostToolUse',
        toolCall: { id: 'call-post', name: 'write_file', args: { path: path.join(wsA, 'PLAN.md') } },
        result: 'ok',
        cwd: wsA,
        ...overrides,
      });

      const offRes = runHook(base(), { cwd: wsA, enabled: false });
      assert.equal(offRes.status, 0);
      assert.equal(offRes.stdout, '', 'Default off must stay silent');

      const disabledRes = runHook(base(), { cwd: wsA, env: { LAVATORY_MD_NUDGE: '0' } });
      assert.equal(disabledRes.status, 0);
      assert.equal(disabledRes.stdout, '', 'Explicit off must stay silent');

      const silentCases = [
        ['error string', base({ error: 'EACCES' })],
        ['error true', base({ error: true })],
        ['error object', base({ error: { message: 'failed' } })],
        ['empty result', base({ result: '' })],
        ['whitespace result', base({ result: '   \n' })],
        ['missing result', { hookEventName: 'PostToolUse', toolCall: base().toolCall, cwd: wsA }],
        ['null result', base({ result: null })],
        ['number result', base({ result: 123 })],
        ['boolean result', base({ result: true })],
        ['object result', base({ result: { ok: true } })],
        ['array result', base({ result: ['ok'] })],
        ['formal README.md', base({ toolCall: { id: 'c', name: 'write_file', args: { path: path.join(wsA, 'README.md') } } })],
        ['formal docs/scratch.md', base({ toolCall: { id: 'c', name: 'write_file', args: { path: path.join(wsA, 'docs', 'scratch.md') } } })],
        ['cross-project wsB', base({ toolCall: { id: 'c', name: 'write_file', args: { path: path.join(wsB, 'PLAN.md') } } })],
        ['forged Write tool', base({ toolCall: { id: 'c', name: 'Write', args: { path: path.join(wsA, 'PLAN.md') } } })],
        ['forged edit_file', base({ toolCall: { id: 'c', name: 'edit_file', args: { path: path.join(wsA, 'PLAN.md') } } })],
        ['forged prefix write_file_v2', base({ toolCall: { id: 'c', name: 'write_file_v2', args: { path: path.join(wsA, 'PLAN.md') } } })],
        ['forged uppercase WRITE_FILE', base({ toolCall: { id: 'c', name: 'WRITE_FILE', args: { path: path.join(wsA, 'PLAN.md') } } })],
        ['forged empty tc.name with tool_name', base({ tool_name: 'write_file', toolCall: { id: 'c', name: '', args: { path: path.join(wsA, 'PLAN.md') } } })],
        ['forged lavatory tool', base({ toolCall: { id: 'c', name: 'mcp__lavatory__write_file', args: { path: path.join(wsA, 'PLAN.md') } } })],
        ['forged PostToolUse without toolCall', { hookEventName: 'PostToolUse', tool_name: 'write_file', tool_input: { Path: path.join(wsA, 'PLAN.md') }, result: 'ok', cwd: wsA }],
        ['forged array toolCall', base({ toolCall: [] })],
        ['forged SessionStart with result', base({ hookEventName: 'SessionStart' })],
      ];

      for (const [label, payload] of silentCases) {
        const res = runHook(payload, { cwd: wsA });
        assert.equal(res.status, 0, `${label}: must exit 0`);
        assert.equal(res.stdout, '', `${label}: must stay silent`);
      }
    });
  });
});
