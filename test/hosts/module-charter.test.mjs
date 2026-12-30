import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI_PATH = path.join(ROOT, 'src', 'cli', 'cli.mjs');
const SKILL_PATH = path.join(ROOT, 'plugin', 'skills', 'lavatory-workflow', 'SKILL.md');
const REF_REL = 'references/module-charter.md';

function runCli(args, cwd) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => typeof v === 'string'));
  delete env.LAVATORY_MODE;
  delete env.LAVATORY_WORKSPACE;
  const res = spawnSync(process.execPath, [CLI_PATH, ...args], { cwd, encoding: 'utf8', env });
  assert.equal(res.error, undefined, res.error?.message);
  return { status: res.status, data: JSON.parse(res.stdout) };
}

function runJsonOk(args, cwd) {
  const { status, data } = runCli(args, cwd);
  assert.equal(status, 0, `${args.join(' ')} failed: ${JSON.stringify(data)}`);
  assert.equal(data.ok, true);
  return data;
}

test('lavatory-workflow skill links opt-in module charter reference with safeguards', () => {
  const skill = fs.readFileSync(SKILL_PATH, 'utf8');
  assert.ok(skill.includes(REF_REL), `SKILL.md must link ${REF_REL}`);
  assert.match(skill, /opt-in|explicit(?:ly)?\s+(?:enable|request|invoke)|明确启用|按需/i);
  const refPath = path.resolve(path.dirname(SKILL_PATH), REF_REL);
  assert.ok(fs.existsSync(refPath), `${REF_REL} must exist`);
  const ref = fs.readFileSync(refPath, 'utf8');
  assert.match(ref, /opt-in|explicit(?:ly)?\s+(?:enable|request|invoke)|明确启用|按需/i);
  assert.match(ref, /frozen/i);
  assert.match(ref, /verifying/i);
  assert.match(ref, /decision/);
  assert.match(ref, /feature-<id>/);
  assert.match(ref, /--expected-version|expectedVersion|VERSION_CONFLICT/);
  assert.match(ref, /--promotable\s+false|promotable:\s*false|不可晋升/);
});

test('module charter lifecycle uses normal decision card, version guard, and non-promotable flag', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lav-charter-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  runJsonOk(['init', '--workspace', dir, '--project', 'charter-demo', '--summary', 'Charter fixture', '--domain', 'core:Core', '--json'], dir);

  const base = ['--workspace', dir, '--key', 'feature-demo', '--category', 'decision', '--domain', 'core', '--title', 'Feature demo charter', '--promotable', 'false', '--json'];
  runJsonOk(['save', ...base, '--summary', 'frozen: demo charter baseline', '--body', 'Goal: deliver demo\nSide: spike A', '--expected-version', '0'], dir);

  const read1 = runJsonOk(['read', 'feature-demo', '--full', '--json', '--workspace', dir], dir);
  const v1 = read1.cards[0].version;
  assert.equal(v1, 1);

  runJsonOk(['save', ...base, '--summary', 'verifying: demo charter check', '--body', 'Goal: deliver demo\nRationale: keep baseline\nSide: spike A', '--expected-version', String(v1)], dir);

  const conflict = runCli(['save', ...base, '--summary', 'frozen: stale overwrite', '--body', 'stale', '--expected-version', String(v1)], dir);
  assert.notEqual(conflict.status, 0);
  assert.equal(conflict.data.ok, false);
  assert.equal(conflict.data.code, 'VERSION_CONFLICT');

  const read2 = runJsonOk(['read', 'feature-demo', '--full', '--json', '--workspace', dir], dir);
  const card = read2.cards[0];
  assert.equal(card.key, 'feature-demo');
  assert.equal(card.category, 'decision');
  assert.equal(card.version, v1 + 1);
  assert.equal(card.promotable, false);
  assert.match(card.summary, /verifying/i);
  assert.match(card.body, /Goal: deliver demo/);
  assert.match(card.body, /Rationale: keep baseline/);
  assert.match(card.body, /Side: spike A/);
});
