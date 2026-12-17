import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, cp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { initLocalProject } from '../local-project.mjs';

const launcher = fileURLToPath(new URL('../launcher.mjs', import.meta.url));
const entry = (p) => ({ uri: pathToFileURL(p).href, name: 'test' });
const cleanEnv = (home, extra = {}) => {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !/^(LAVATORY_|PROJECT_DOCS_)/.test(k)) env[k] = v;
  }
  return { ...env, LAVATORY_HISTORY: '1', LAVATORY_HOME: home, ...extra };
};
const call = async (client, name) => {
  const r = await client.callTool({ name, arguments: {} });
  if (r.isError) throw new Error(`${name} error`);
  return JSON.parse(r.content[0].text);
};
const openWithHandler = async (cwd, env, handleRoots) => {
  const client = new Client(
    { name: 'local-test', version: '1' },
    { capabilities: { roots: { listChanged: true } } },
  );
  client.setRequestHandler(ListRootsRequestSchema, handleRoots);
  const transport = new StdioClientTransport({ command: process.execPath, args: [launcher], cwd, env });
  try {
    await client.connect(transport);
  } catch (err) {
    await client.close().catch(() => {});
    throw err;
  }
  return client;
};
const open = (cwd, env, getRoots) => openWithHandler(cwd, env, async () => ({ roots: getRoots() }));

test('local roots isolate same project across roots', async () => {
  const base = await mkdtemp(join(tmpdir(), 'lav-roots-'));
  const A = join(base, 'A'), B = join(base, 'B'), C = join(base, 'C'), D = join(base, 'D');
  const home = join(base, 'home');
  let c1, c2;
  try {
    await mkdir(A);
    await mkdir(B);
    await mkdir(C);
    await mkdir(D);
    await mkdir(home);
    const a = initLocalProject(A);
    assert.match(a.project, /^lav-[0-9a-f]{32}$/);
    assert.equal(a.dataDir, join(a.root, '.lavatory', 'local'));
    await cp(join(A, '.lavatory'), join(B, '.lavatory'), { recursive: true });
    await cp(join(A, '.lavatory'), join(C, '.lavatory'), { recursive: true });
    await writeFile(join(C, '.lavatory', 'project.json'), '{"version":1,');
    let roots = [entry(A)];
    c1 = await open(A, cleanEnv(home), () => roots);
    await c1.sendRootsListChanged();
    await call(c1, 'doc_list');
    for (const next of [[entry(B)], [], [entry(C)]]) {
      roots = next;
      await c1.sendRootsListChanged();
      await assert.rejects(call(c1, 'doc_list'));
      await assert.rejects(call(c1, 'history_list'));
    }
    roots = [entry(A)];
    await c1.sendRootsListChanged();
    await call(c1, 'doc_list');
    await c1.close();
    c1 = undefined;
    c2 = await open(D, cleanEnv(home, { LAVATORY_ROOT: A }), () => []);
    await call(c2, 'doc_list');
    await c2.close();
    c2 = undefined;
    for (const key of ['LAVATORY_PROJECT', 'PROJECT_DOCS_PROJECT']) {
      await assert.rejects(async () => {
        const c3 = await open(D, cleanEnv(home, { LAVATORY_ROOT: A, [key]: 'lav-other' }), () => []);
        try {
          await call(c3, 'doc_list');
        } finally {
          await c3.close();
        }
      });
    }
  } finally {
    await c1?.close();
    await c2?.close();
    await rm(base, { recursive: true, force: true });
  }
});

test('LAVATORY_TRACE inside a non-Git local project root is ignored', async () => {
  const base = await mkdtemp(join(tmpdir(), 'lav-trace-local-'));
  const projectDir = join(base, 'project');
  const subDir = join(projectDir, 'nested', 'sub');
  const otherDir = join(base, 'other');
  const home = join(base, 'home');
  let c1, c2, c3;
  try {
    await mkdir(subDir, { recursive: true });
    await mkdir(otherDir);
    await mkdir(home);
    initLocalProject(projectDir);

    const rootTrace = join(projectDir, 'trace.jsonl');
    c1 = await open(subDir, cleanEnv(home, { LAVATORY_TRACE: rootTrace }), () => [entry(projectDir)]);
    await call(c1, 'doc_list');
    assert.equal(existsSync(rootTrace), false);
    await c1.close();
    c1 = undefined;

    const lavatoryTrace = join(projectDir, '.lavatory', 'trace.jsonl');
    c2 = await open(otherDir, cleanEnv(home, { LAVATORY_ROOT: projectDir, LAVATORY_TRACE: lavatoryTrace }), () => []);
    await call(c2, 'doc_list');
    assert.equal(existsSync(lavatoryTrace), false);
    await c2.close();
    c2 = undefined;

    const outsideTrace = join(base, 'outside-trace.jsonl');
    c3 = await open(otherDir, cleanEnv(home, { LAVATORY_ROOT: projectDir, LAVATORY_TRACE: outsideTrace }), () => []);
    await call(c3, 'doc_list');
    assert.equal(existsSync(outsideTrace), true);
  } finally {
    await c1?.close();
    await c2?.close();
    await c3?.close();
    await rm(base, { recursive: true, force: true });
  }
});

test('listRoots error and timeout fail closed on a local-bound server', async () => {
  const base = await mkdtemp(join(tmpdir(), 'lav-roots-failclosed-'));
  const A = join(base, 'A');
  const home = join(base, 'home');
  const pendingResolvers = [];
  let cErr, cTimeout;
  try {
    await mkdir(A);
    await mkdir(home);
    initLocalProject(A);

    cErr = await openWithHandler(A, cleanEnv(home), async () => {
      throw new Error('simulated listRoots failure');
    });
    const errDoc = await cErr.callTool({ name: 'doc_list', arguments: {} });
    assert.equal(errDoc.isError, true);
    assert.equal(JSON.parse(errDoc.content[0].text).code, 'PROJECT_DENIED');
    const errHist = await cErr.callTool({ name: 'history_list', arguments: {} });
    assert.equal(errHist.isError, true);
    assert.equal(JSON.parse(errHist.content[0].text).code, 'PROJECT_DENIED');
    await cErr.close();
    cErr = undefined;

    let mode = 'hang';
    cTimeout = await openWithHandler(A, cleanEnv(home), () => {
      if (mode === 'ok') {
        return Promise.resolve({ roots: [entry(A)] });
      }
      return new Promise((resolve) => {
        pendingResolvers.push(() => resolve({ roots: [] }));
      });
    });
    const timeoutDoc = await cTimeout.callTool({ name: 'doc_list', arguments: {} });
    assert.equal(timeoutDoc.isError, true);
    assert.equal(JSON.parse(timeoutDoc.content[0].text).code, 'PROJECT_DENIED');
    const timeoutHist = await cTimeout.callTool({ name: 'history_list', arguments: {} });
    assert.equal(timeoutHist.isError, true);
    assert.equal(JSON.parse(timeoutHist.content[0].text).code, 'PROJECT_DENIED');

    mode = 'ok';
    await cTimeout.sendRootsListChanged();
    const recovered = await call(cTimeout, 'doc_list');
    assert.equal(recovered.ok, true);
  } finally {
    for (const finish of pendingResolvers) finish();
    await cErr?.close();
    await cTimeout?.close();
    await rm(base, { recursive: true, force: true });
  }
});
