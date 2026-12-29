import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  formatTtyReceipt,
  initWorkspace,
  runEngineCli,
  sanitizeForTty,
} from '../../src/core/lav-engine.mjs';

function withTempWorkspace(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'lav-receipts-'));
  try {
    const init = initWorkspace({ workspace: dir, projectId: 'receipt-test', projectSummary: 'receipt tests' });
    assert.equal(init.ok, true);
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runCliCaptured(argv, { isTTY = false } = {}) {
  const origWrite = process.stdout.write;
  const origDesc = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  let out = '';
  process.stdout.write = (chunk) => {
    out += String(chunk);
    return true;
  };
  Object.defineProperty(process.stdout, 'isTTY', {
    value: isTTY,
    configurable: true,
    enumerable: true,
  });
  try {
    const code = runEngineCli(argv);
    return { code, stdout: out };
  } finally {
    process.stdout.write = origWrite;
    if (origDesc) {
      Object.defineProperty(process.stdout, 'isTTY', origDesc);
    } else {
      delete process.stdout.isTTY;
    }
  }
}

test('sanitizeForTty strips ANSI CSI/OSC, C0/C1 control chars, and bidi controls', () => {
  const dirty = '\u001b]0;spoof\u0007\u001b[31mHello\u001b[0m\r\n\t\u0007\u0008\u007f\u009bWorld\u202e!\u2066?\u200f';
  const cleaned = sanitizeForTty(dirty, 40);
  assert.equal(cleaned.includes('\u001b'), false);
  assert.equal(cleaned.includes('\r'), false);
  assert.equal(cleaned.includes('\n'), false);
  assert.equal(cleaned.includes('\u0007'), false);
  assert.equal(cleaned.includes('\u007f'), false);
  assert.equal(cleaned.includes('\u009b'), false);
  assert.equal(cleaned.includes('\u202e'), false);
  assert.equal(cleaned.includes('\u2066'), false);
  assert.equal(cleaned.includes('\u200f'), false);
  assert.match(cleaned, /Hello/);
  assert.match(cleaned, /World/);
});

test('formatTtyReceipt reports private, action, version, and sanitized short title accurately', () => {
  const jotCreated = formatTtyReceipt('jot', {
    ok: true,
    action: 'created',
    duplicate: false,
    card: { key: 'jot-1234567890abcdef', version: 1, title: '\u001b[32mQuick\nNote\u001b[0m' },
  });
  assert.ok(jotCreated.includes('私有'));
  assert.ok(jotCreated.includes('已创建'));
  assert.ok(jotCreated.includes('v1'));
  assert.ok(jotCreated.includes('Quick Note'));
  assert.equal(jotCreated.includes('\u001b'), false);
  assert.equal(jotCreated.includes('\n'), false);

  const jotDup = formatTtyReceipt('jot', {
    ok: true,
    action: 'duplicate',
    duplicate: true,
    card: { key: 'jot-1234567890abcdef', version: 1, title: 'Quick Note' },
  });
  assert.ok(jotDup.includes('私有'));
  assert.ok(jotDup.includes('重复未变更'));
  assert.ok(jotDup.includes('v1'));

  const saveCreated = formatTtyReceipt('save', {
    ok: true,
    card: { key: 'k1', version: 1, title: 'Created Card' },
  });
  assert.ok(saveCreated.includes('私有'));
  assert.ok(saveCreated.includes('已创建'));
  assert.ok(saveCreated.includes('v1'));
  assert.ok(saveCreated.includes('Created Card'));

  const saveUpdated = formatTtyReceipt('save', {
    ok: true,
    card: { key: 'k1', version: 2, title: 'Updated Card' },
  });
  assert.ok(saveUpdated.includes('已更新'));
  assert.ok(saveUpdated.includes('v2'));

  const patched = formatTtyReceipt('patch', {
    ok: true,
    card: { key: 'k1', version: 3, title: 'Patched Card' },
  });
  assert.ok(patched.includes('私有'));
  assert.ok(patched.includes('已更新'));
  assert.ok(patched.includes('v3'));

  const archived = formatTtyReceipt('archive', {
    ok: true,
    card: { key: 'k1', version: 4, title: 'Archived Card' },
  });
  assert.ok(archived.includes('私有'));
  assert.ok(archived.includes('已归档'));
  assert.ok(archived.includes('v4'));

  const batched = formatTtyReceipt('apply', {
    ok: true,
    saved: [{ key: 'a', version: 1 }, { key: 'b', version: 2 }],
    archived: [{ key: 'c', version: 3 }],
    superseded: ['old-k'],
    focus: { key: 'current', version: 2, summary: '\u001b[33mBatch Focus\u001b[0m' },
  });
  assert.ok(batched.includes('私有'));
  assert.ok(batched.includes('批量完成'));
  assert.ok(batched.includes('创建1'));
  assert.ok(batched.includes('更新1'));
  assert.ok(batched.includes('归档1'));
  assert.ok(batched.includes('替代1'));
  assert.ok(batched.includes('焦点v2'));
  assert.ok(batched.includes('Batch Focus'));
  assert.equal(batched.includes('\u001b'), false);
});

test('runEngineCli uses TTY receipts only for interactive human output and preserves non-TTY and JSON contracts', () => {
  withTempWorkspace((dir) => {
    const saveTty = runCliCaptured([
      'save',
      '--workspace', dir,
      '--key', 'demo-card',
      '--category', 'note',
      '--title', '\u001b[31mDemo Title\u001b[0m',
      '--summary', 'Demo summary',
      '--body', 'Initial body text',
    ], { isTTY: true });
    assert.equal(saveTty.code, 0);
    assert.match(saveTty.stdout, /\[私有\] 已创建 \(demo-card v1\) — Demo Title/);
    assert.equal(saveTty.stdout.includes('\u001b'), false);

    const patchNonTty = runCliCaptured([
      'patch',
      '--workspace', dir,
      '--key', 'demo-card',
      '--old', 'Initial',
      '--new', 'Updated',
      '--expected-version', '1',
    ], { isTTY: false });
    assert.equal(patchNonTty.code, 0);
    assert.equal(patchNonTty.stdout.trim(), 'Patched demo-card (v2)');

    const archiveTty = runCliCaptured([
      'archive',
      '--workspace', dir,
      '--key', 'demo-card',
      '--expected-version', '2',
    ], { isTTY: true });
    assert.equal(archiveTty.code, 0);
    assert.match(archiveTty.stdout, /\[私有\] 已归档 \(demo-card v3\)/);

    const jotCreateTty = runCliCaptured([
      'jot',
      '--workspace', dir,
      'TTY 速记文本',
    ], { isTTY: true });
    assert.equal(jotCreateTty.code, 0);
    assert.match(jotCreateTty.stdout, /\[私有\] 已创建 \(jot-[a-f0-9]{16} v1\) — TTY 速记文本/);

    const jotDupTty = runCliCaptured([
      'jot',
      '--workspace', dir,
      'TTY 速记文本',
    ], { isTTY: true });
    assert.equal(jotDupTty.code, 0);
    assert.match(jotDupTty.stdout, /\[私有\] 重复未变更 \(jot-[a-f0-9]{16} v1\) — TTY 速记文本/);

    const jotDupNonTty = runCliCaptured([
      'jot',
      '--workspace', dir,
      'TTY 速记文本',
    ], { isTTY: false });
    assert.equal(jotDupNonTty.code, 0);
    assert.match(jotDupNonTty.stdout, /^Duplicate jot-[a-f0-9]{16} \(v1\)\n$/);

    const jotJsonOnTty = runCliCaptured([
      'jot',
      '--workspace', dir,
      '--json',
      'TTY 速记文本',
    ], { isTTY: true });
    assert.equal(jotJsonOnTty.code, 0);
    const parsed = JSON.parse(jotJsonOnTty.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.action, 'duplicate');
    assert.equal(parsed.duplicate, true);
    assert.equal(parsed.card.version, 1);

    const batchFile = path.join(dir, 'batch.json');
    writeFileSync(
      batchFile,
      JSON.stringify({
        cards: [
          {
            key: 'batch-note',
            category: 'note',
            domain: 'global',
            title: 'Batch Note',
            summary: 'Batch note summary',
            body: 'Batch note body',
          },
        ],
        focus: { summary: 'Batch Focus Summary' },
      }),
      'utf8',
    );
    const batchTty = runCliCaptured([
      'apply',
      '--workspace', dir,
      '--file', batchFile,
    ], { isTTY: true });
    assert.equal(batchTty.code, 0);
    assert.match(batchTty.stdout, /\[私有\] 批量完成 \(创建1 更新0 归档0 替代0 焦点v1\) — Batch Focus Summary/);
  });
});
