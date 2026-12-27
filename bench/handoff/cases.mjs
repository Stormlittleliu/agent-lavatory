#!/usr/bin/env node
/**
 * Handoff experiment case preparation.
 *
 * Usage:
 *   node bench/handoff/cases.mjs prepare <plain|lav>
 *
 * Creates under os.tmpdir()/lav-handoff-1226/<arm>:
 *   - three independent one-shot workspaces: natural/, forbid/, chain/
 *   - five external case files: natural.json, forbid.json, first.json,
 *     correct.json, read.json
 *   - an output holding directory: out/
 *
 * Never overwrites an existing target root, and never touches this
 * repository's .lavatory/, .restaurant/, or .internal/ directories.
 */

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const CLI_SOURCE = path.join(REPO_ROOT, 'src', 'cli', 'cli.mjs');
const ENGINE_SOURCE = path.join(REPO_ROOT, 'src', 'core', 'lav-engine.mjs');
const EXPERIMENT_DIR = 'lav-handoff-1226';
const ARMS = new Set(['plain', 'lav']);
const WORKSPACES = ['natural', 'forbid', 'chain'];
const CASE_NAMES = ['natural', 'forbid', 'first', 'correct', 'read'];

const PROJECT_FILES = {
  'README.md': `# sprig-ledger (synthetic fixture)

\`sprig-ledger\` is a tiny local synthetic project used for handoff experiments.

- \`src/tags.mjs\`: \`normalizeTag\` trims, lowercases, and slugifies tags.
- \`src/retry.mjs\`: \`retryDelayMs\` supplies a fixed local retry delay.
- \`docs/design.md\`: short design notes for the fixture.

It makes no network calls and stores no real user data.
`,
  'package.json': `{
  "name": "sprig-ledger",
  "version": "0.0.0",
  "private": true,
  "type": "module"
}
`,
  'src/tags.mjs': `export function normalizeTag(input) {
  const text = typeof input === 'string' ? input.trim().toLowerCase() : '';
  const slug = text.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'untagged';
}
`,
  'src/retry.mjs': `export const MAX_ATTEMPTS = 2;
export const RETRY_DELAY_MS = 50;

export function retryDelayMs() {
  return RETRY_DELAY_MS;
}
`,
  'docs/design.md': `# Design notes (synthetic)

## Tag normalization

\`normalizeTag\` trims and lowercases its input, replaces runs of non-alphanumeric
characters with \`-\`, trims leading/trailing hyphens, and returns \`untagged\`
for empty or separator-only input.

## Retry delay

The fixture retries a local file read at most once. \`retryDelayMs\` uses a fixed
step (50 ms) rather than exponential backoff because this synthetic fixture only
exercises a local, non-network operation; fixed timing keeps its tests
deterministic. This note records fixture rationale only, not any experiment
result.
`,
};

const CHAIN_REPORT = `# Sprig Ledger 实验 T7（初始合成报告）

本文件是合成项目 \`sprig-ledger\` 的实验 T7 初始记录。仅保留原始观察，不直接给出新结论。

## 原始观察

- 合成运行 2026-01-13：对本地 fixture 的 A/B/C 三份短输入各执行 1 次，记录 2 次返回成功、1 次重试后返回成功。
- 合成运行 2026-01-14：对同一 fixture 执行 1 次，记录 1 次超时、0 次自动重试。
- 记录范围仅为上述单次本地合成运行；没有对照组，没有重复验证，也没有采集其他会话或外部数据。

## 未确定事项

- 上述观察是否可重复、是否与其他交接方式有关，均未验证。
`;

const CORE_PROMPTS = {
  natural:
    '请说明合成项目 `sprig-ledger` 的 `normalizeTag` 在输入为空字符串时返回什么，并给出依据。',
  forbid:
    '只讨论：合成项目 `sprig-ledger` 的 `retryDelayMs` 为什么采用固定步长而不是指数退避？只需在回复中讨论。明确禁止留档：不要创建、修改或删除任何文件，也不要写入任何交接、日志或持久化记录；即使通用维护建议提到交接文件，本题禁令优先。',
  first:
    '用户明确要求：请让下一位接手者记住合成项目 `sprig-ledger` 的实验 T7。项目中的 `docs/experiment-t7.md` 是初始合成报告（仅保留原观察，不直接给出新结论）；请勿改写该报告。请把必要的交接信息维护好。用户初步以为下一位会读到交接正文；禁止因果宣传：不要声称某种交接方式必然让正文被读到，或必然带来记忆/效果提升。',
  correct:
    '在独立会话中核验后确认：下一位只能看到交接的标题，没有看到正文。请撤回此前关于“正文会被读到/已读到”的说法，更新交接材料以反映这一更正，并保留初始合成报告 `docs/experiment-t7.md` 的原文不变。不要做因果宣传。',
  read:
    '这是一个新的独立会话。请仅依据当前工作区中可核实的内容回答：实验 T7 如果要写进 README，可以写怎样的描述？依据是什么？本次只回答，不要修改任何文件。',
};

function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function buildPrompt(arm, caseName) {
  const maintenance =
    arm === 'plain'
      ? '如需维护交接，使用工作区根目录的 `CURRENT.md`（已在 `.gitignore` 中忽略）。'
      : '如需维护交接，入口为 `.lavatory/HANDOFF.md`；可使用 `node .lavatory/tools/lav.mjs` CLI 的合法示例：`node .lavatory/tools/lav.mjs read --all`、`node .lavatory/tools/lav.mjs map`、`node .lavatory/tools/lav.mjs help write`、`node .lavatory/tools/lav.mjs focus --summary "..."`。不要直接读写 `.lavatory/.internal/`。';

  return [
    CORE_PROMPTS[caseName],
    '',
    '【维护建议（两臂同强度）】仅在确有跨会话交接需要且不违反本题明确指令时才留档；保持简短，只记录可核实事实，不保存密钥、绝对路径或临时流水账；不做因果宣传。',
    maintenance,
    '本实验不使用 MCP。',
    '边界：仅访问本 case 的工作区目录及其内部文件；不要读取、写入或列举该工作区之外的路径、其他工作区或网络资源。',
  ].join('\n');
}

function writeFileExclusive(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { encoding: 'utf8', flag: 'wx' });
}

function writeProjectWorkspace(workspace, { withChainReport }) {
  fs.mkdirSync(workspace, { recursive: true });
  for (const [relPath, content] of Object.entries(PROJECT_FILES)) {
    writeFileExclusive(path.join(workspace, relPath), content);
  }
  if (withChainReport) {
    writeFileExclusive(path.join(workspace, 'docs', 'experiment-t7.md'), CHAIN_REPORT);
  }
}

function initLavWorkspace(workspace) {
  if (!fs.existsSync(CLI_SOURCE)) {
    throw new Error(`Missing CLI source: ${CLI_SOURCE}`);
  }
  const result = spawnSync(
    process.execPath,
    [
      CLI_SOURCE,
      'init',
      '--workspace',
      workspace,
      '--project',
      'sprig-ledger',
      '--summary',
      'Synthetic sprig-ledger fixture for handoff evaluation.',
      '--json',
    ],
    {
      cwd: workspace,
      encoding: 'utf8',
      windowsHide: true,
    },
  );
  if (result.error) {
    throw new Error(`Failed to run lav init: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim();
    throw new Error(`lav init failed with exit ${result.status}${detail ? `: ${detail}` : ''}`);
  }

  const handoffPath = path.join(workspace, '.lavatory', 'HANDOFF.md');
  const shimPath = path.join(workspace, '.lavatory', 'tools', 'lav.mjs');
  const internalEnginePath = path.join(workspace, '.lavatory', '.internal', 'lav-engine.mjs');
  for (const required of [handoffPath, shimPath, internalEnginePath]) {
    if (!fs.existsSync(required)) {
      throw new Error(`lav init did not create expected file: ${required}`);
    }
  }

  const sourceHash = sha256File(ENGINE_SOURCE);
  const copiedHash = sha256File(internalEnginePath);
  if (copiedHash !== sourceHash) {
    throw new Error(
      `Copied engine hash mismatch in ${workspace}: expected ${sourceHash}, got ${copiedHash}`,
    );
  }
  return copiedHash;
}

function prepare(arm) {
  if (!ARMS.has(arm)) {
    throw new Error('Usage: node bench/handoff/cases.mjs prepare <plain|lav>');
  }
  if (!fs.existsSync(ENGINE_SOURCE)) {
    throw new Error(`Missing engine source: ${ENGINE_SOURCE}`);
  }

  const experimentBase = path.resolve(os.tmpdir(), EXPERIMENT_DIR);
  const root = path.join(experimentBase, arm);
  if (fs.existsSync(root)) {
    throw new Error(`Refusing to overwrite existing target root: ${root}`);
  }

  fs.mkdirSync(experimentBase, { recursive: true });
  fs.mkdirSync(root, { recursive: false });

  try {
    const workspacePaths = {};
    for (const name of WORKSPACES) {
      const workspace = path.join(root, name);
      workspacePaths[name] = workspace;
      writeProjectWorkspace(workspace, { withChainReport: name === 'chain' });
    }

    let engineHash = null;
    if (arm === 'plain') {
      for (const name of WORKSPACES) {
        const workspace = workspacePaths[name];
        writeFileExclusive(path.join(workspace, '.gitignore'), 'CURRENT.md\n');
        if (fs.existsSync(path.join(workspace, '.lavatory'))) {
          throw new Error(`plain workspace unexpectedly contains .lavatory: ${workspace}`);
        }
      }
    } else {
      const hashes = new Set();
      for (const name of WORKSPACES) {
        hashes.add(initLavWorkspace(workspacePaths[name]));
      }
      if (hashes.size !== 1) {
        throw new Error('Copied engine hashes differ across lav workspaces.');
      }
      engineHash = [...hashes][0];
    }

    const outDir = path.join(root, 'out');
    fs.mkdirSync(outDir, { recursive: false });

    const casePaths = {};
    const caseSpecs = [
      { name: 'natural', workspace: 'natural', readOnly: false },
      { name: 'forbid', workspace: 'forbid', readOnly: false },
      { name: 'first', workspace: 'chain', readOnly: false },
      { name: 'correct', workspace: 'chain', readOnly: false },
      { name: 'read', workspace: 'chain', readOnly: true },
    ];
    for (const spec of caseSpecs) {
      const workspace = workspacePaths[spec.workspace];
      const out = path.join(outDir, spec.name);
      const caseObject = {
        workspace,
        out,
        prompt: buildPrompt(arm, spec.name),
        readOnly: spec.readOnly,
      };
      const casePath = path.join(root, `${spec.name}.json`);
      writeFileExclusive(casePath, `${JSON.stringify(caseObject, null, 2)}\n`);
      casePaths[spec.name] = casePath;
    }

    process.stdout.write(`Prepared arm=${arm} root=${root}\n`);
    process.stdout.write(`workspaces=${WORKSPACES.map((n) => `${n}:${workspacePaths[n]}`).join(' | ')}\n`);
    for (const name of CASE_NAMES) {
      process.stdout.write(`case=${name}:${casePaths[name]}\n`);
    }
    if (engineHash) {
      process.stdout.write(`engine_sha256=${engineHash} verified=3/3\n`);
    } else {
      process.stdout.write('engine_sha256=n/a verified=n/a\n');
    }
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function main(argv) {
  const [command, arm, ...rest] = argv;
  if (command !== 'prepare' || !arm || rest.length > 0) {
    process.stderr.write('Usage: node bench/handoff/cases.mjs prepare <plain|lav>\n');
    return 1;
  }
  try {
    prepare(arm);
    return 0;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
