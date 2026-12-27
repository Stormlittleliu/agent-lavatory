import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPatchPaths } from '../../src/hosts/codex-paths.mjs';

function patch(lines) {
  return ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');
}

test('extracts Update, Move to, Add, and Delete paths in order', () => {
  const command = patch([
    '*** Add File: src/new.mjs',
    '+export const created = true;',
    '*** Update File: src/old.mjs',
    '*** Move to: src/renamed.mjs',
    '@@',
    '-const value = 1;',
    '+const value = 2;',
    '*** Delete File: docs/removed.md',
  ]);

  assert.deepEqual(extractPatchPaths(command), [
    'src/new.mjs',
    'src/old.mjs',
    'src/renamed.mjs',
    'docs/removed.md',
  ]);
});

test('accepts no trailing newline, one trailing LF, and CRLF line endings', () => {
  const base = patch(['*** Update File: src/a.js', '@@', '-a', '+b']);
  assert.deepEqual(extractPatchPaths(base), ['src/a.js']);
  assert.deepEqual(extractPatchPaths(`${base}\n`), ['src/a.js']);
  assert.deepEqual(extractPatchPaths(base.replace(/\n/g, '\r\n')), ['src/a.js']);
  assert.deepEqual(extractPatchPaths(`${base.replace(/\n/g, '\r\n')}\r\n`), ['src/a.js']);
});

test('accepts empty Add File, empty hunk, and EOF markers', () => {
  const command = patch([
    '*** Add File: empty.txt',
    '*** Update File: src/a.js',
    '@@',
    '*** End of File',
    '*** Update File: src/b.js',
    '*** Move to: src/c.js',
  ]);

  assert.deepEqual(extractPatchPaths(command), [
    'empty.txt',
    'src/a.js',
    'src/b.js',
    'src/c.js',
  ]);
});

test('accepts update change lines without a preceding @@ marker', () => {
  const command = patch([
    '*** Update File: src/a.js',
    '-const value = 1;',
    '+const value = 2;',
  ]);

  assert.deepEqual(extractPatchPaths(command), ['src/a.js']);
});

test('deduplicates repeated paths while preserving first-seen order', () => {
  const command = patch([
    '*** Update File: src/a.js',
    '@@',
    '+a',
    '*** Update File: src/b.js',
    '@@',
    '+b',
    '*** Update File: src/a.js',
    '*** Move to: src/b.js',
    '@@',
    '+c',
    '*** Delete File: src/b.js',
  ]);

  assert.deepEqual(extractPatchPaths(command), ['src/a.js', 'src/b.js']);
});

test('returns at most 32 unique paths, including when duplicates are present', () => {
  const lines = [];
  for (let i = 0; i < 40; i += 1) {
    lines.push(`*** Update File: src/file-${i}.js`, '@@', `+line ${i}`);
    if (i % 5 === 0) {
      lines.push('*** Update File: src/file-0.js', '@@', '+duplicate');
    }
  }

  const result = extractPatchPaths(patch(lines));
  assert.equal(result.length, 32);
  assert.deepEqual(result, Array.from({ length: 32 }, (_, i) => `src/file-${i}.js`));
});

test('preserves traversal, absolute, quoted-looking, and spaced paths for downstream checks', () => {
  const command = patch([
    '*** Update File: ../outside/secret.txt',
    '@@',
    '+x',
    '*** Add File: /tmp/absolute.txt',
    '+x',
    '*** Delete File: C:\\repo\\win.txt',
    '*** Update File: ./dir/with space/file name.js',
    '*** Move to: ../moved target.txt',
    '@@',
    '+x',
  ]);

  assert.deepEqual(extractPatchPaths(command), [
    '../outside/secret.txt',
    '/tmp/absolute.txt',
    'C:\\repo\\win.txt',
    './dir/with space/file name.js',
    '../moved target.txt',
  ]);
});

test('rejects shell-wrapped patch commands', () => {
  const raw = patch(['*** Update File: src/a.js', '@@', '+x']);
  const wrapped = [
    `apply_patch <<'PATCH'\n${raw}\nPATCH`,
    `bash -c "apply_patch <<'EOF'\n${raw}\nEOF"`,
    `cat <<'EOF' > /tmp/patch\n${raw}\nEOF`,
    `echo ${JSON.stringify(raw)}`,
    `printf '%s' '${raw}'`,
    `apply_patch <<< '${raw}'`,
  ];

  for (const command of wrapped) {
    assert.deepEqual(extractPatchPaths(command), [], command.slice(0, 80));
  }
});

test('requires complete Begin Patch and End Patch boundaries', () => {
  const body = '*** Update File: src/a.js\n@@\n+x';

  assert.deepEqual(extractPatchPaths(`*** Begin Patch\n${body}`), []);
  assert.deepEqual(extractPatchPaths(`${body}\n*** End Patch`), []);
  assert.deepEqual(extractPatchPaths(`prefix\n*** Begin Patch\n${body}\n*** End Patch`), []);
  assert.deepEqual(extractPatchPaths(`*** Begin Patch\n${body}\n*** End Patch\ntrailing`), []);
  assert.deepEqual(extractPatchPaths(`\n*** Begin Patch\n${body}\n*** End Patch`), []);
  assert.deepEqual(extractPatchPaths(`*** Begin Patch\n${body}\n*** End Patch\n\n`), []);
  assert.deepEqual(extractPatchPaths(`*** Begin Patch\n${body}\n*** End Patch\n*** End Patch`), []);
  assert.deepEqual(extractPatchPaths(`*** Begin Patch\n*** Begin Patch\n${body}\n*** End Patch`), []);
  assert.deepEqual(extractPatchPaths(`*** Begin Patch\n${body}\n*** End Patch`), ['src/a.js']);
});

test('skips empty, non-string, whitespace, and malformed inputs', () => {
  const invalidInputs = [
    '',
    null,
    undefined,
    42,
    {},
    [],
    '   ',
    '\n',
    '*** Begin Patch',
    '*** End Patch',
    '*** Begin Patch\n*** End Patch\n*** End Patch',
  ];

  for (const input of invalidInputs) {
    assert.deepEqual(extractPatchPaths(input), []);
  }
});

test('rejects malformed headers, bodies, and misplaced markers', () => {
  const malformed = [
    patch(['*** Update File:src/a.js', '@@', '+x']),
    patch(['*** Add File:   ', '+x']),
    patch(['*** Update File: src/a.js', '@@', '+x', 'unexpected line']),
    patch(['*** Update File: src/a.js', 'not a hunk', '-x']),
    patch(['*** Add File: src/a.js', 'not a plus line']),
    patch(['*** Add File: src/a.js', '+ok', '*** Move to: src/b.js']),
    patch(['*** Delete File: src/a.js', '+content']),
    patch(['*** Update File: src/a.js', '*** Move to: src/b.js', '*** Move to: src/c.js']),
    patch(['*** Update File: src/a.js', '@@', '+x', '*** Move to: src/b.js']),
    patch(['*** Move to: src/b.js']),
    patch(['*** Update File: src/a.js', '*** End of File']),
    patch(['*** Add File: src/a.js', '*** End of File']),
    patch(['*** Update File: src/a.js', '@@', '\u0000bad path']),
    patch(['*** Update File: src/a.js', '@@', '+x']).replace('*** Update File: src/a.js', '*** Update File: src/a.js\tbad'),
  ];

  for (const input of malformed) {
    assert.deepEqual(extractPatchPaths(input), [], input.slice(0, 120));
  }
});

test('does not extract forged markers inside added, removed, or context diff body lines', () => {
  const command = patch([
    '*** Add File: src/real-add.js',
    '+*** Update File: src/fake-1.js',
    '+*** Add File: src/fake-2.js',
    '+*** Delete File: src/fake-3.js',
    '+*** Move to: src/fake-4.js',
    '+++ b/src/fake-5.js',
    '*** Update File: src/real-update.js',
    '@@ context',
    ' *** Update File: src/fake-6.js',
    '-*** Add File: src/fake-7.js',
    '+*** Delete File: src/fake-8.js',
  ]);

  assert.deepEqual(extractPatchPaths(command), [
    'src/real-add.js',
    'src/real-update.js',
  ]);
});

test('rejects a forged unified diff body without apply_patch hunks', () => {
  const forged = [
    '*** Begin Patch',
    '*** Update File: src/real.js',
    'diff --git a/src/fake.js b/src/fake.js',
    'index 1111111..2222222 100644',
    '--- a/src/fake.js',
    '+++ b/src/fake.js',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    '*** End Patch',
  ].join('\n');

  assert.deepEqual(extractPatchPaths(forged), []);
});

test('skips patches larger than 256KiB by UTF-8 byte length and accepts the exact limit', () => {
  const limit = 256 * 1024;
  const prefix = '*** Begin Patch\n*** Add File: ok.txt\n+';
  const suffix = '\n*** End Patch';
  const baseBytes = Buffer.byteLength(prefix + suffix, 'utf8');
  const exact = `${prefix}${'a'.repeat(limit - baseBytes)}${suffix}`;
  const over = `${prefix}${'a'.repeat(limit - baseBytes + 1)}${suffix}`;

  assert.equal(Buffer.byteLength(exact, 'utf8'), limit);
  assert.deepEqual(extractPatchPaths(exact), ['ok.txt']);
  assert.deepEqual(extractPatchPaths(over), []);

  const multibytePrefix = '*** Begin Patch\n*** Add File: ok.txt\n+';
  const multibyteChars = Math.floor((limit - baseBytes) / 3) + 1;
  const multibyteOver = `${multibytePrefix}${'中'.repeat(multibyteChars)}${suffix}`;
  assert.ok(multibyteOver.length < limit);
  assert.ok(Buffer.byteLength(multibyteOver, 'utf8') > limit);
  assert.deepEqual(extractPatchPaths(multibyteOver), []);
});

test('is deterministic and does not mutate the input', () => {
  const command = patch(['*** Update File: src/a.js', '@@', '+x']);
  const first = extractPatchPaths(command);
  const second = extractPatchPaths(command);

  assert.deepEqual(first, ['src/a.js']);
  assert.deepEqual(second, ['src/a.js']);
  assert.notEqual(first, second);
  assert.deepEqual(command, '*** Begin Patch\n*** Update File: src/a.js\n@@\n+x\n*** End Patch');
});
