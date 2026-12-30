import test from 'node:test';
import assert from 'node:assert/strict';

import { describePassiveHost, normalize, preview } from '../../src/hosts/passive-protocol.mjs';

const CWD = '/repo';
const WIN_CWD = 'C:\\repo';

test('normalize claude PostToolBatch aggregates explicit file paths', () => {
  const result = normalize('claude', {
    session_id: 's1',
    cwd: CWD,
    agent_id: 'coder',
    tool_calls: [
      { tool_name: 'Read', tool_input: { file_path: '/repo/a.js' } },
      { tool_name: 'Write', tool_input: { file_path: '/repo/b.js' } },
      { tool_name: 'Edit', tool_input: { file_path: '/repo/c.js' } },
      { tool_name: 'Bash', tool_input: { command: 'cat /repo/secret.js' } },
      { tool_name: 'Grep', tool_input: { pattern: 'x', path: '/repo/d.js' } },
      { tool_name: 'Read', tool_input: {} },
    ],
  });
  assert.deepEqual(result, {
    host: 'claude',
    sid: 's1',
    agent: 'coder',
    cwd: CWD,
    paths: ['/repo/a.js', '/repo/b.js', '/repo/c.js'],
  });
});

test('normalize defaults agent to main when agent_id is absent and trims scalar ids', () => {
  const result = normalize('claude', {
    session_id: '  s2  ',
    cwd: CWD,
    tool_calls: [{ tool_name: 'Read', tool_input: { file_path: '/repo/a.js' } }],
  });
  assert.equal(result.sid, 's2');
  assert.equal(result.agent, 'main');
});

test('normalize rejects invalid provided agent_id instead of degrading to main', () => {
  const base = {
    session_id: 's1',
    cwd: CWD,
    tool_name: 'read_file',
    tool_input: { file_path: '/repo/a.js' },
  };
  for (const bad of ['', '   ', null, 123, {}, 'bad\nagent', 'x'.repeat(300)]) {
    assert.equal(normalize('codex', { ...base, agent_id: bad }), null, `agent_id=${String(bad)}`);
  }
  assert.equal(normalize('codex', { ...base, agent_id: undefined }).agent, 'main');
  assert.equal(normalize('codex', base).agent, 'main');

  const dsh = {
    sid: 'dsh-sid',
    cwd: CWD,
    tool_name: 'read_file',
    tool_input: { file_path: '/repo/a.js' },
  };
  for (const bad of ['', '   ', null, 123, 'bad\r\nagent']) {
    assert.equal(normalize('dsh', { ...dsh, agent: bad }), null, `agent=${String(bad)}`);
  }
  assert.equal(normalize('dsh', dsh).agent, 'main');
});

test('normalize enforces provided hook_event_name matches the expected host event', () => {
  const base = { session_id: 's1', cwd: CWD };
  const cases = [
    [
      'claude',
      'PostToolBatch',
      { tool_calls: [{ tool_name: 'Read', tool_input: { file_path: '/repo/a.js' } }] },
    ],
    ['codex', 'PostToolUse', { tool_name: 'read_file', tool_input: { file_path: '/repo/a.js' } }],
    ['gemini', 'AfterTool', { tool_name: 'read_file', tool_input: { file_path: '/repo/a.js' } }],
    ['antigravity', 'PostToolUse', { tool_name: 'read_file', tool_input: { file_path: '/repo/a.js' } }],
  ];
  for (const [host, event, extra] of cases) {
    assert.ok(normalize(host, { ...base, ...extra, hook_event_name: event }), `${host} matching event`);
    assert.equal(
      normalize(host, { ...base, ...extra, hook_event_name: 'WrongEvent' }),
      null,
      `${host} mismatched event`,
    );
    assert.ok(normalize(host, { ...base, ...extra }), `${host} absent event`);
  }
  assert.ok(
    normalize('codex', {
      ...base,
      ...cases[1][2],
      hook_event_name: undefined,
    }),
  );
  assert.equal(
    normalize('dsh', {
      sid: 'dsh-sid',
      cwd: CWD,
      hook_event_name: 'PostToolUse',
      tool_name: 'read_file',
      tool_input: { file_path: '/repo/a.js' },
    }),
    null,
  );
});

test('normalize claude rejects missing, empty, failed, self, and non-whitelisted calls', () => {
  const base = {
    session_id: 's1',
    cwd: CWD,
    tool_calls: [{ tool_name: 'Read', tool_input: { file_path: '/repo/a.js' } }],
  };
  assert.equal(normalize('claude', null), null);
  assert.equal(normalize('claude', {}), null);
  assert.equal(normalize('unknown', base), null);
  assert.equal(normalize('claude', { ...base, session_id: '' }), null);
  assert.equal(normalize('claude', { ...base, session_id: undefined }), null);
  assert.equal(normalize('claude', { ...base, cwd: 'repo' }), null);
  assert.equal(normalize('claude', { ...base, cwd: '   ' }), null);
  assert.equal(normalize('claude', { ...base, tool_calls: [] }), null);
  assert.equal(normalize('claude', { ...base, tool_calls: 'Read' }), null);
  assert.equal(normalize('claude', { ...base, is_error: true }), null);
  assert.equal(normalize('claude', { ...base, success: false }), null);
  assert.equal(
    normalize('claude', {
      ...base,
      tool_calls: [{ tool_name: 'Read', tool_input: { file_path: '/repo/a.js' }, tool_response: { is_error: true } }],
    }),
    null,
  );
  assert.equal(
    normalize('claude', {
      ...base,
      tool_calls: [{ tool_name: 'read', tool_input: { file_path: '/repo/a.js' }, error: 'boom' }],
    }),
    null,
  );
  assert.equal(
    normalize('claude', {
      ...base,
      tool_calls: [{ tool_name: 'mcp__mcp-agent-lavatory__write_file', tool_input: { file_path: '/repo/a.js' } }],
    }),
    null,
  );
  assert.equal(
    normalize('claude', {
      ...base,
      tool_calls: [{ tool_name: 'apply_patch', tool_input: { patch: '*** Begin Patch' } }],
    }),
    null,
  );
});

test('normalize ignores result body content and never parses shell input', () => {
  const result = normalize('claude', {
    session_id: 's1',
    cwd: CWD,
    tool_calls: [
      {
        tool_name: 'Bash',
        tool_input: { command: 'echo /repo/shell.js', file_path: '/repo/sneaky.js' },
        tool_response: { content: 'created /repo/result-only.js' },
      },
      {
        tool_name: 'Read',
        tool_input: { file_path: '/repo/a.js' },
        tool_response: '{"file_path":"/repo/result-only.js"}',
      },
    ],
  });
  assert.deepEqual(result.paths, ['/repo/a.js']);
});

test('normalize rejects failed tool calls but keeps successful ones in a batch', () => {
  const result = normalize('claude', {
    session_id: 's1',
    cwd: CWD,
    tool_calls: [
      { tool_name: 'Write', tool_input: { file_path: '/repo/failed.js' }, tool_response: { is_error: true } },
      { tool_name: 'Write', tool_input: { file_path: '/repo/ok.js' }, tool_response: { is_error: false } },
    ],
  });
  assert.deepEqual(result.paths, ['/repo/ok.js']);
});

test('normalize codex PostToolUse handles snake_case fields and failures', () => {
  const result = normalize('codex', {
    session_id: 'cx',
    cwd: WIN_CWD,
    agent_id: 'codex-agent',
    tool_name: 'write_file',
    tool_input: { file_path: 'C:\\repo\\x.md' },
    tool_response: { ok: true, content: 'done' },
  });
  assert.deepEqual(result, {
    host: 'codex',
    sid: 'cx',
    agent: 'codex-agent',
    cwd: WIN_CWD,
    paths: ['C:\\repo\\x.md'],
  });
  assert.equal(
    normalize('codex', {
      session_id: 'cx',
      cwd: WIN_CWD,
      tool_name: 'write_file',
      tool_input: { file_path: 'C:\\repo\\x.md' },
      tool_response: { error: 'EACCES' },
    }),
    null,
  );
  assert.equal(
    normalize('codex', {
      session_id: 'cx',
      cwd: WIN_CWD,
      tool_name: 'write_file',
      tool_input: { file_path: 'C:\\repo\\x.md' },
      ok: false,
    }),
    null,
  );
  assert.equal(
    normalize('codex', {
      session_id: 'cx',
      cwd: WIN_CWD,
      toolName: 'write_file',
      tool_input: { file_path: 'C:\\repo\\x.md' },
    }),
    null,
  );
});

test('normalize codex apply_patch extracts paths from tool_input.command only for codex', () => {
  const command = [
    '*** Begin Patch',
    '*** Update File: src/a.js',
    '@@',
    '-old',
    '+new',
    '*** Add File: src/b.js',
    '+hello',
    '*** End Patch',
  ].join('\n');
  const result = normalize('codex', {
    session_id: 'cx',
    cwd: WIN_CWD,
    hook_event_name: 'PostToolUse',
    tool_name: 'apply_patch',
    tool_input: { command },
  });
  assert.deepEqual(result.paths, ['src/a.js', 'src/b.js']);

  assert.equal(
    normalize('claude', {
      session_id: 's1',
      cwd: CWD,
      tool_calls: [{ tool_name: 'apply_patch', tool_input: { command } }],
    }),
    null,
  );
  assert.equal(
    normalize('gemini', {
      session_id: 'gm',
      cwd: CWD,
      tool_name: 'apply_patch',
      tool_input: { command },
    }),
    null,
  );
  assert.equal(
    normalize('codex', {
      session_id: 'cx',
      cwd: WIN_CWD,
      tool_name: 'apply_patch',
      tool_input: { file_path: 'src/c.js' },
    }),
    null,
  );
  assert.equal(
    normalize('codex', {
      session_id: 'cx',
      cwd: WIN_CWD,
      tool_name: 'apply_patch',
      tool_input: { command: 'not a patch' },
    }),
    null,
  );
  assert.equal(
    normalize('codex', {
      session_id: 'cx',
      cwd: WIN_CWD,
      tool_name: 'apply_patch',
      tool_input: { command },
      tool_response: { is_error: true },
    }),
    null,
  );

  const lines = ['*** Begin Patch'];
  for (let i = 0; i < 20; i += 1) {
    lines.push(`*** Add File: src/f-${i}.js`, '+x');
  }
  lines.push('*** End Patch');
  const capped = normalize('codex', {
    session_id: 'cx',
    cwd: WIN_CWD,
    tool_name: 'apply_patch',
    tool_input: { command: lines.join('\n') },
  });
  assert.equal(capped.paths.length, 16);
  assert.equal(capped.paths[0], 'src/f-0.js');
});

test('normalize gemini AfterTool supports read_file, replace, and multi-path reads', () => {
  const read = normalize('gemini', {
    session_id: 'gm',
    cwd: CWD,
    tool_name: 'read_file',
    tool_input: { file_path: '/repo/a.ts' },
    tool_response: { kind: 'success' },
  });
  assert.equal(read.host, 'gemini');
  assert.equal(read.agent, 'main');
  assert.deepEqual(read.paths, ['/repo/a.ts']);

  const replace = normalize('gemini', {
    session_id: 'gm',
    cwd: CWD,
    tool_name: 'replace',
    tool_input: { file_path: '/repo/b.ts', old_string: 'a', new_string: 'b' },
  });
  assert.deepEqual(replace.paths, ['/repo/b.ts']);

  const many = normalize('gemini', {
    session_id: 'gm',
    cwd: CWD,
    agent_id: 'gm-agent',
    tool_name: 'read_many_files',
    tool_input: { paths: ['/repo/a.ts', '/repo/b.ts'] },
  });
  assert.equal(many.agent, 'gm-agent');
  assert.deepEqual(many.paths, ['/repo/a.ts', '/repo/b.ts']);

  assert.equal(
    normalize('gemini', {
      session_id: 'gm',
      cwd: CWD,
      tool_name: 'run_shell_command',
      tool_input: { command: 'echo /repo/a.ts' },
      tool_response: { isError: true },
    }),
    null,
  );
});

test('normalize antigravity PostToolUse recognizes portable file tools', () => {
  for (const toolName of ['write_file', 'Write', 'create_file', 'save_file', 'edit_file', 'read_file']) {
    const result = normalize('antigravity', {
      session_id: 'ag',
      cwd: CWD,
      tool_name: toolName,
      tool_input: { path: '/repo/ag.js' },
    });
    assert.equal(result?.host, 'antigravity', toolName);
    assert.deepEqual(result.paths, ['/repo/ag.js'], toolName);
  }
  assert.equal(
    normalize('antigravity', {
      session_id: 'ag',
      cwd: CWD,
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf .' },
    }),
    null,
  );
  assert.equal(
    normalize('antigravity', {
      session_id: 'ag',
      cwd: CWD,
      tool_name: 'Write',
      tool_input: { file_path: '/repo/ag.js' },
    })?.agent,
    'main',
  );
  const absolute = normalize('antigravity', {
    session_id: 'ag',
    cwd: CWD,
    hook_event_name: 'PostToolUse',
    tool_name: 'write_file',
    tool_input: { AbsolutePath: '/repo/abs.js' },
  });
  assert.deepEqual(absolute.paths, ['/repo/abs.js']);
  const target = normalize('antigravity', {
    session_id: 'ag',
    cwd: CWD,
    hook_event_name: 'PostToolUse',
    tool_name: 'Write',
    tool_input: { TargetFile: '/repo/target.js' },
  });
  assert.deepEqual(target.paths, ['/repo/target.js']);
});

test('normalize dsh uses contract fields and requires sid and absolute cwd', () => {
  const result = normalize('dsh', {
    sid: 'dsh-sid',
    agent: 'dsh-agent',
    cwd: WIN_CWD,
    tool_name: 'edit',
    tool_input: { filePath: 'C:\\repo\\dsh.js' },
  });
  assert.deepEqual(result, {
    host: 'dsh',
    sid: 'dsh-sid',
    agent: 'dsh-agent',
    cwd: WIN_CWD,
    paths: ['C:\\repo\\dsh.js'],
  });

  const defaultAgent = normalize('dsh', {
    sid: 'dsh-sid',
    cwd: '/repo',
    tool_name: 'read_file',
    tool_input: { file_path: '/repo/a.js' },
  });
  assert.equal(defaultAgent.agent, 'main');

  assert.equal(
    normalize('dsh', {
      session_id: 'dsh-sid',
      cwd: '/repo',
      tool_name: 'read_file',
      tool_input: { file_path: '/repo/a.js' },
    }),
    null,
  );
  assert.equal(
    normalize('dsh', {
      sid: 'dsh-sid',
      cwd: 'relative/path',
      tool_name: 'read_file',
      tool_input: { file_path: '/repo/a.js' },
    }),
    null,
  );
  assert.equal(
    normalize('dsh', {
      sid: 'dsh-sid',
      cwd: '/repo',
      tool_name: 'mcp__mcp-agent-lavatory__lav_read',
      tool_input: { file_path: '/repo/a.js' },
    }),
    null,
  );
});

test('normalize caps paths, tool calls, path length, and drops empty or synthetic paths', () => {
  const manyPaths = Array.from({ length: 100 }, (_, i) => `/repo/file-${i}.js`);
  const single = normalize('codex', {
    session_id: 's1',
    cwd: CWD,
    tool_name: 'read_file',
    tool_input: { paths: manyPaths },
  });
  assert.equal(single.paths.length, 16);
  assert.equal(single.paths[0], '/repo/file-0.js');

  const manyCalls = Array.from({ length: 100 }, (_, i) => ({
    tool_name: 'Read',
    tool_input: { file_path: `/repo/call-${i}.js` },
  }));
  const batched = normalize('claude', {
    session_id: 's1',
    cwd: CWD,
    tool_calls: manyCalls,
  });
  assert.equal(batched.paths.length, 16);
  assert.equal(batched.paths[0], '/repo/call-0.js');

  assert.equal(
    normalize('codex', {
      session_id: 's1',
      cwd: CWD,
      tool_name: 'read_file',
      tool_input: { file_path: `${'/x'.repeat(3000)}` },
    }),
    null,
  );

  const deduped = normalize('codex', {
    session_id: 's1',
    cwd: CWD,
    tool_name: 'read_file',
    tool_input: { paths: ['/repo/a.js', '/repo/a.js', '   ', '/repo/b.js'] },
  });
  assert.deepEqual(deduped.paths, ['/repo/a.js', '/repo/b.js']);
});

test('preview returns host-specific additional context with only safe key/version', () => {
  const hit = { key: 'auth-flow', version: 3, summary: 'SECRET BODY', body: 'do not leak' };
  assert.deepEqual(preview('claude', hit), {
    hookSpecificOutput: { hookEventName: 'PostToolBatch', additionalContext: 'lavatory:auth-flow@v3' },
  });
  assert.deepEqual(preview('codex', hit), {
    hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'lavatory:auth-flow@v3' },
  });
  assert.deepEqual(preview('gemini', hit), {
    hookSpecificOutput: { hookEventName: 'AfterTool', additionalContext: 'lavatory:auth-flow@v3' },
  });
  assert.deepEqual(preview('antigravity', hit), {
    additional_context: 'lavatory:auth-flow@v3',
  });
  const serialized = JSON.stringify(preview('claude', hit));
  assert.equal(serialized.includes('SECRET'), false);
  assert.equal(serialized.includes('do not leak'), false);
});

test('preview returns null for dsh, invalid hosts, and unsafe pointers', () => {
  const hit = { key: 'auth-flow', version: 1 };
  assert.equal(preview('dsh', hit), null);
  assert.equal(preview('unknown', hit), null);
  assert.equal(preview('claude', null), null);
  assert.equal(preview('claude', { key: '../etc/passwd', version: 1 }), null);
  assert.equal(preview('claude', { key: 'bad key', version: 1 }), null);
  assert.equal(preview('claude', { key: 'auth', version: -1 }), null);
  assert.equal(preview('claude', { key: 'auth', version: 0 }), null);
  assert.equal(preview('claude', { key: 'auth', version: '1; rm -rf /' }), null);
  assert.equal(preview('claude', { key: 'auth', version: 1.5 }), null);
});

test('describePassiveHost returns frozen capability matrix and rejects unknown hosts', () => {
  const expectedMatrix = [
    ['claude', { observation: 'batch', preview: 'hook', delivery: 'unsupported' }],
    ['codex', { observation: 'single', preview: 'hook', delivery: 'unsupported' }],
    ['gemini', { observation: 'single', preview: 'hook', delivery: 'unsupported' }],
    ['antigravity', { observation: 'single', preview: 'additional_context', delivery: 'unsupported' }],
    ['dsh', { observation: 'single', preview: 'unsupported', delivery: 'unsupported' }],
  ];
  for (const [host, expected] of expectedMatrix) {
    const actual = describePassiveHost(host);
    assert.deepEqual(actual, expected, host);
    assert.equal(Object.isFrozen(actual), true, `${host} is frozen`);
    assert.throws(() => {
      actual.observation = 'mutated';
    }, TypeError);
    assert.equal(describePassiveHost(host).observation, expected.observation, `${host} remains intact`);
  }

  const unsupported = { observation: 'unsupported', preview: 'unsupported', delivery: 'unsupported' };
  const unknownHosts = [
    'unknown',
    '',
    'CLAUDE',
    ' claude ',
    'toString',
    'constructor',
    '__proto__',
    'hasOwnProperty',
    'valueOf',
    null,
    undefined,
    123,
    {},
    ['claude'],
    Symbol('claude'),
  ];
  for (const badHost of unknownHosts) {
    const actual = describePassiveHost(badHost);
    assert.deepEqual(actual, unsupported, String(badHost));
    assert.equal(Object.isFrozen(actual), true, `${String(badHost)} is frozen`);
    assert.throws(() => {
      actual.delivery = 'hook';
    }, TypeError);
  }
});

test('normalize and preview reject prototype keys and non-string hosts', () => {
  const payload = {
    session_id: 's1',
    cwd: CWD,
    tool_name: 'read_file',
    tool_input: { file_path: '/repo/a.js' },
  };
  const hit = { key: 'auth-flow', version: 1 };
  const badHosts = [
    'toString',
    'constructor',
    '__proto__',
    'hasOwnProperty',
    'valueOf',
    null,
    undefined,
    123,
    {},
    ['claude'],
    Symbol('claude'),
  ];
  for (const badHost of badHosts) {
    assert.equal(normalize(badHost, payload), null, `normalize ${String(badHost)}`);
    assert.equal(preview(badHost, hit), null, `preview ${String(badHost)}`);
  }
});
