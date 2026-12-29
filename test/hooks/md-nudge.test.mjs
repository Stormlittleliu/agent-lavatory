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

test('plugin/hooks/md-nudge.mjs has zero external deps, stays within 90 lines, and is stateless', () => {
  const src = fs.readFileSync(HOOK_PATH, 'utf8');
  assert.ok(src.startsWith('#!/usr/bin/env node'), 'Expected node shebang');
  const lineCount = src.replace(/\r?\n$/, '').split(/\r?\n/).length;
  assert.ok(lineCount <= 90, `Expected <= 90 lines, got ${lineCount}`);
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
