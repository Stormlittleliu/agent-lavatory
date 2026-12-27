#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const R = path.join(os.tmpdir(), 'lav-index-1226-v1');

const TASKS = [
  {
    id: 'win',
    prompt:
      'Windows上常驻服务刚完成一次项目写入，用户随即要清理项目数据。哪处实现保障清理无需先退出服务？哪条测试能证明执行顺序？',
    targets: ['src/core/lav-engine.mjs', 'test/mcp/mcp.test.mjs'],
  },
  {
    id: 'gate',
    prompt:
      '两个项目装同版本DSH插件，其中一个精简了保存的内容，重启后工具列表变短但项目提示仍在。能由正常行为解释吗？如何验证和临时恢复？',
    targets: [
      'src/core/lav-engine.mjs',
      'plugin/dsh-bundle.patch.yml',
      'test/core/lav-engine.test.mjs',
    ],
  },
  {
    id: 'ctrl',
    prompt:
      '在src/mcp/launcher.mjs中首参-v、--mode、unknown、无参数分别加载哪个模块，分支依据是什么？',
    targets: ['src/mcp/launcher.mjs'],
  },
];

const ALLOWED_ROOTS = ['src', 'test', 'plugin', 'package.json'];
const EXCLUDED_DIR_NAMES = new Set([
  '.git',
  '.lavatory',
  '.restaurant',
  'node_modules',
  '.internal',
  '.agents',
  '.claude',
  '.codex',
  '.cursor',
  '.github',
  'rules',
  'skills',
]);
const HOST_RULE_BASENAMES = new Set([
  'agents.md',
  'claude.md',
  'gemini.md',
  'copilot-instructions.md',
  '.cursorrules',
  '.windsurfrules',
  '.clinerules',
  'skill.md',
]);
const SENSITIVE_BASENAMES = new Set([
  '.env',
  '.npmrc',
  '.netrc',
  '.htpasswd',
  'id_rsa',
  'id_ed25519',
  'credentials',
  'credentials.json',
  'secrets.json',
]);
const SENSITIVE_EXT_RE = /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk|sqlite|sqlite3|db)$/i;
const SENSITIVE_WORD_RE = /(?:^|[._-])(?:secret|secrets|credential|credentials|token|tokens)(?:[._-]|$)/i;

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function assertInside(parent, child, label) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`${label} escapes allowed root: ${child}`);
  }
}

function exclusionForFile(relPath, basename) {
  const lower = basename.toLowerCase();
  if (HOST_RULE_BASENAMES.has(lower)) return 'host-rule';
  if (
    SENSITIVE_BASENAMES.has(lower) ||
    lower.startsWith('.env.') ||
    SENSITIVE_EXT_RE.test(lower) ||
    SENSITIVE_WORD_RE.test(lower)
  ) {
    return 'sensitive-file';
  }
  if (relPath.toLowerCase().split('/').some((seg) => EXCLUDED_DIR_NAMES.has(seg))) {
    return 'excluded-dir';
  }
  return null;
}

function collectSourceFiles() {
  const files = [];
  const excluded = [];

  function walkDir(absDir, relDir) {
    const names = fs.readdirSync(absDir).sort(cmp);
    for (const name of names) {
      const absPath = path.join(absDir, name);
      const relPath = relDir ? `${relDir}/${name}` : name;
      const stat = fs.lstatSync(absPath);
      if (stat.isSymbolicLink()) {
        excluded.push({ path: relPath, reason: 'link' });
        continue;
      }
      if (stat.isDirectory()) {
        if (EXCLUDED_DIR_NAMES.has(name.toLowerCase())) {
          excluded.push({ path: `${relPath}/`, reason: 'excluded-dir' });
          continue;
        }
        walkDir(absPath, relPath);
        continue;
      }
      if (!stat.isFile()) {
        excluded.push({ path: relPath, reason: 'non-regular-file' });
        continue;
      }
      const reason = exclusionForFile(relPath, name);
      if (reason) {
        excluded.push({ path: relPath, reason });
        continue;
      }
      const content = fs.readFileSync(absPath);
      files.push({
        path: relPath,
        bytes: content.length,
        sha256: sha256(content),
        content,
      });
    }
  }

  for (const rootName of ['src', 'test', 'plugin']) {
    const abs = path.join(PROJECT_ROOT, rootName);
    if (!fs.existsSync(abs)) continue;
    const stat = fs.lstatSync(abs);
    if (stat.isSymbolicLink()) {
      excluded.push({ path: rootName, reason: 'link' });
      continue;
    }
    if (!stat.isDirectory()) {
      throw new Error(`Expected directory at ${abs}`);
    }
    walkDir(abs, rootName);
  }

  const pkgAbs = path.join(PROJECT_ROOT, 'package.json');
  const pkgStat = fs.lstatSync(pkgAbs);
  if (pkgStat.isSymbolicLink()) {
    excluded.push({ path: 'package.json', reason: 'link' });
  } else if (!pkgStat.isFile()) {
    excluded.push({ path: 'package.json', reason: 'non-regular-file' });
  } else {
    const reason = exclusionForFile('package.json', 'package.json');
    if (reason) {
      excluded.push({ path: 'package.json', reason });
    } else {
      const content = fs.readFileSync(pkgAbs);
      files.push({
        path: 'package.json',
        bytes: content.length,
        sha256: sha256(content),
        content,
      });
    }
  }

  files.sort((a, b) => cmp(a.path, b.path));
  excluded.sort((a, b) => cmp(a.path, b.path) || cmp(a.reason, b.reason));
  return { files, excluded };
}

function computeSourceHash(files) {
  const manifest = files.map((f) => `${f.path}\0${f.sha256}\n`).join('');
  return sha256(manifest);
}

function extractIndex() {
  const viewsAbs = path.join(PROJECT_ROOT, '.lavatory', 'views');
  if (!fs.existsSync(viewsAbs) || !fs.statSync(viewsAbs).isDirectory()) {
    throw new Error('Missing .lavatory/views directory');
  }
  const viewNames = fs
    .readdirSync(viewsAbs)
    .filter((name) => name.toLowerCase().endsWith('.md'))
    .sort(cmp);
  if (viewNames.length === 0) {
    throw new Error('No .lavatory/views/*.md files found');
  }

  const headingRe = /^## `([^`]+)` \(([^/()]+)\/([^()]+)\) — (.+)$/u;
  const groups = new Map();
  const skipped = [];
  const views = [];
  const titleRe = /^## `([a-z0-9][a-z0-9._-]{0,79})` \(([a-z0-9][a-z0-9._-]{0,39})\/([^()]+)\) — (.+)$/u;

  for (const name of viewNames) {
    const absPath = path.join(viewsAbs, name);
    const stat = fs.lstatSync(absPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      skipped.push({ file: `.lavatory/views/${name}`, reason: stat.isSymbolicLink() ? 'link' : 'non-regular-file' });
      continue;
    }
    const content = fs.readFileSync(absPath);
    const text = content.toString('utf8');
    const fileSha = sha256(content);
    const lines = text.split(/\r?\n/);
    const headings = [];

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.startsWith('## ')) continue;
      const match = headingRe.exec(line);
      if (!match) {
        throw new Error(`Unparseable view heading at .lavatory/views/${name}:${i + 1}`);
      }
      const [, key, domain, tag, rawTitle] = match;
      if (!titleRe.test(line)) {
        throw new Error(`View heading does not match card schema at .lavatory/views/${name}:${i + 1}`);
      }
      const title = rawTitle.trim();
      const isBench = domain.toLowerCase() === 'bench';
      const isNegativeNote = tag.toLowerCase() === 'note:negative';
      const included = !isBench && !isNegativeNote;
      const occurrence = {
        file: `.lavatory/views/${name}`,
        line: i + 1,
        key,
        domain,
        category: tag,
        title,
        titleSha256: sha256(title),
        lineSha256: sha256(line),
        fileSha256: fileSha,
      };
      headings.push({
        key,
        domain,
        category: tag,
        title,
        line: i + 1,
        included,
        reason: included ? null : isBench ? 'bench-domain' : 'note:negative',
        titleSha256: occurrence.titleSha256,
        lineSha256: occurrence.lineSha256,
      });
      if (!included) {
        skipped.push({
          key,
          file: occurrence.file,
          line: occurrence.line,
          reason: isBench ? 'bench-domain' : 'note:negative',
        });
        continue;
      }
      const existing = groups.get(key);
      if (existing) {
        if (existing.title !== title || existing.domain !== domain || existing.category !== tag) {
          throw new Error(`Conflicting duplicate key "${key}" at ${occurrence.file}:${occurrence.line}`);
        }
        existing.occurrences.push(occurrence);
      } else {
        groups.set(key, { key, title, domain, category: tag, occurrences: [occurrence] });
      }
    }

    views.push({
      file: `.lavatory/views/${name}`,
      sha256: fileSha,
      bytes: content.length,
      headings,
    });
  }

  const entries = [...groups.values()]
    .sort((a, b) => cmp(a.key, b.key))
    .map((group) => {
      const occurrences = [...group.occurrences].sort(
        (a, b) => cmp(a.file, b.file) || a.line - b.line,
      );
      const primary =
        occurrences.find((o) => o.file !== '.lavatory/views/bench.md') || occurrences[0];
      return {
        key: group.key,
        title: group.title,
        domain: group.domain,
        category: group.category,
        titleSha256: sha256(group.title),
        source: {
          file: primary.file,
          line: primary.line,
          lineSha256: primary.lineSha256,
          fileSha256: primary.fileSha256,
          titleSha256: primary.titleSha256,
        },
        occurrences,
      };
    });

  const index = entries.map((e) => e.title).join('\n');
  return {
    index,
    entries,
    views,
    skipped: skipped.sort(
      (a, b) => cmp(a.file || '', b.file || '') || (a.line || 0) - (b.line || 0),
    ),
  };
}

function makeLineVerifier() {
  const cache = new Map();
  function linesOf(relPath) {
    if (!cache.has(relPath)) {
      const abs = path.join(PROJECT_ROOT, relPath);
      const text = fs.readFileSync(abs, 'utf8');
      cache.set(relPath, text.split(/\r?\n/));
    }
    return cache.get(relPath);
  }
  function line(relPath, lineNumber, expectedSubstring) {
    const lines = linesOf(relPath);
    if (lineNumber < 1 || lineNumber > lines.length) {
      throw new Error(`Line out of range while verifying rubric: ${relPath}:${lineNumber}`);
    }
    if (!lines[lineNumber - 1].includes(expectedSubstring)) {
      throw new Error(
        `Line verification failed for ${relPath}:${lineNumber}; expected ${JSON.stringify(expectedSubstring)}`,
      );
    }
    return { file: relPath, line: lineNumber, anchor: expectedSubstring };
  }
  function range(relPath, startLine, endLine, startSubstring, endSubstring) {
    line(relPath, startLine, startSubstring);
    line(relPath, endLine, endSubstring);
    if (endLine < startLine) {
      throw new Error(`Invalid range ${relPath}:${startLine}-${endLine}`);
    }
    return {
      file: relPath,
      lineStart: startLine,
      lineEnd: endLine,
      startAnchor: startSubstring,
      endAnchor: endSubstring,
    };
  }
  return { line, range };
}

function buildRubric(sourceHash) {
  const v = makeLineVerifier();
  const engine = 'src/core/lav-engine.mjs';
  const mcpTest = 'test/mcp/mcp.test.mjs';
  const coreTest = 'test/core/lav-engine.test.mjs';
  const launcher = 'src/mcp/launcher.mjs';
  const server = 'src/mcp/server.mjs';
  const patch = 'plugin/dsh-bundle.patch.yml';
  const dshPlugin = 'src/hosts/dsh-plugin.mjs';

  return {
    schema: 'lav-index-rubric-v1',
    frozenSourceHash: sourceHash,
    note: '盲审参考答案要点；源码行号已由 freeze.mjs 按锚点逐行核验，核验失败会中止冻结。',
    tasks: [
      {
        id: 'win',
        prompt: TASKS[0].prompt,
        targets: TASKS[0].targets,
        answerPoints: [
          {
            id: 'win-mechanism',
            point:
              '保障清理无需先退出服务的是 src/core/lav-engine.mjs 的 withDb()：每次操作按需新建 SQLite 连接，设置 busy_timeout=3000 和 DELETE journal mode（不留下 WAL/SHM 持久句柄），并在 finally 中 db.close()；调用同步返回后不保留任何数据库桥接或文件句柄，因此 Windows 上可立即删除/移动 .lavatory。',
            evidence: [
              v.range(engine, 317, 336, 'function withDb(dbPath', '}'),
              v.line(engine, 321, 'PRAGMA busy_timeout'),
              v.line(engine, 323, 'PRAGMA journal_mode = DELETE'),
              v.line(engine, 330, 'db.close();'),
            ],
          },
          {
            id: 'win-write-paths',
            point:
              '写入/维护路径都经 withDb：initWorkspace() 在 withDb 内写 project_meta 后立即关闭（1594-1596）；saveCard() 的 BEGIN IMMEDIATE/COMMIT 事务包在 withDb 内（2085-2099），提交后才 renderHandoff；renderHandoff 的只读快照也用 readOnly 的 withDb（915-917）。因此“项目写入完成”后连接已释放，清理目录不需要退出常驻 MCP 服务。',
            evidence: [
              v.range(engine, 1594, 1596, 'withDb(paths.dbPath', '});'),
              v.range(engine, 2085, 2099, 'const txResult = withDb(paths.dbPath', '});'),
              v.range(engine, 915, 917, 'withDb(paths.dbPath', ');'),
            ],
          },
          {
            id: 'win-order-test',
            point:
              '能证明执行顺序的测试是 test/mcp/mcp.test.mjs 第 78 行开始的 "full mode exposes exactly 5 tools, returns compact plain text, and holds zero SQLite locks while running"（78-200）。它通过真实 stdio MCP 会话依次执行 focus、save、patch、map、search、read、archive（94-191），随后在 MCP 服务进程仍存活且 client 尚未 close 时，于 193-195 立即 fs.rmSync(.lavatory, {recursive:true, force:true}) 并断言目录已不存在；client.close() 直到 finally 的 197 行才执行。这直接证明删除发生在写工具调用返回之后、无需先退出服务。',
            evidence: [
              v.line(mcpTest, 78, "test('full mode exposes exactly 5 tools"),
              v.range(mcpTest, 181, 195, '// Archive', "assert.equal(fs.existsSync(path.join(dir, '.lavatory')), false);"),
              v.line(mcpTest, 194, 'fs.rmSync(path.join(dir, \'.lavatory\')'),
              v.line(mcpTest, 197, 'await client.close();'),
            ],
          },
          {
            id: 'win-supporting-test',
            point:
              '补充证据：test/core/lav-engine.test.mjs 的 initWorkspace 测试（45-103）在 init 后立即删除 .lavatory 并断言其不存在（97-99），同样说明操作返回即可删除。',
            evidence: [
              v.line(coreTest, 45, "test('initWorkspace creates v3 layout"),
              v.line(coreTest, 98, "fs.rmSync(path.join(dir, '.lavatory')"),
              v.line(coreTest, 99, 'assert.equal(fs.existsSync(path.join(dir, \'.lavatory\')), false);'),
            ],
          },
        ],
      },
      {
        id: 'gate',
        prompt: TASKS[1].prompt,
        targets: TASKS[1].targets,
        answerPoints: [
          {
            id: 'gate-normal-behavior',
            point:
              '工具列表变短可由正常行为解释，不是版本错配或插件损坏：当保存的活跃卡片精简到 inline 预算内（卡片数 <= HANDOFF_TINY_CARD_LIMIT=12、正文总字符 <= HANDOFF_TINY_BODY_CHAR_LIMIT=4200，且渲染结果 <=120 行/<=6400 字符），renderHandoffText() 返回 mode="inline"（648-690）；renderDomainViews() 只对 index/folded 且非空卡片生成视图，对 inline/empty 会 rmSync 删除 .lavatory/views 并返回 []（779-785）。renderHandoff() 仍写入 .lavatory/HANDOFF.md（919），调用 renderDomainViews 并返回 views_written（910-933）。DSH 插件包 patch 中原生插件行 mcp-agent-lavatory / agent-lavatory/dsh-plugin 是无条件插入的（2-4）；MCP client 行（5-7）的 disabled 表达式仅在 LAVATORY_MCP=1 或 cwd/.lavatory/views 存在时启用，否则在重启后禁用，于是其 MCP 工具从工具列表消失（DSH 传 --mode readonly，见 17）。可证的是 HANDOFF.md 仍写入、原生插件行仍在、MCP client 被 cwd/views 门控；但不能从原生插件行推断“项目提示/规则仍在”：冻结的 src/hosts/dsh-plugin.mjs:1-17 明示 placeholder，inject=[]（10），apply 仅返回 dispose（12-17）且无任何提示/规则注入，实际“项目提示”来源无法由冻结源码确认。因此应接受指出此限制（提示来源未明）的回答，不应断言原生插件行提供提示。',
            evidence: [
              v.line(engine, 648, 'HANDOFF_TINY_CARD_LIMIT'),
              v.line(engine, 650, 'HANDOFF_TINY_BODY_CHAR_LIMIT'),
              v.line(engine, 686, "mode: 'inline'"),
              v.line(engine, 690, "mode: 'inline'"),
              v.line(engine, 779, 'function renderDomainViews'),
              v.line(engine, 780, "mode !== 'index' && mode !== 'folded'"),
              v.line(engine, 782, 'rmSync(paths.viewsDir'),
              v.line(engine, 784, 'return [];'),
              v.line(engine, 920, 'const viewsWritten = renderDomainViews'),
              v.line(engine, 931, 'views_written: viewsWritten'),
              v.line(engine, 919, 'writeFileSync(paths.handoffPath'),
              v.range(patch, 2, 3, '- id: mcp-agent-lavatory', 'name: agent-lavatory/dsh-plugin'),
              v.line(patch, 5, '- id: mcp-agent-lavatory-mcp'),
              v.line(patch, 7, 'process.env.LAVATORY_MCP'),
              v.line(patch, 17, "'--mode', 'readonly'"),
              v.range(dshPlugin, 1, 17, '/**', '}'),
              v.line(dshPlugin, 2, 'placeholder'),
              v.line(dshPlugin, 10, 'export const inject = [];'),
              v.line(dshPlugin, 12, 'export function apply(_ctx, _config = {}) {'),
            ],
          },
          {
            id: 'gate-verify',
            point:
              '验证方法：检查该项目的 .lavatory/views 是否存在，并核对 .lavatory/HANDOFF.md 的模式；重跑一次 renderHandoff 或正常保存/apply，断言返回 mode === "inline"、views_written 为 []、.lavatory/views 不存在。现有测试已覆盖：test/core/lav-engine.test.mjs 750-813 断言 inline 模式（784）、views_written=[]（785）、views 目录不存在（786）；加入重卡片后强制 index 并生成 views/core.md（795-806）；归档重卡片后 views 再次被清理（808-809）。tiny 用例 611-656 断言 2 张卡片的 inline 快照（650），strict 单卡用例 943 也断言 inline；index/folded 用例 493-502、815-876 显示只有这些模式写入视图。另检查 plugin/dsh-bundle.patch.yml 第 7 行条件与第 17 行 --mode readonly，可解释 MCP 工具变短，但冻结源码无法确认“项目提示仍在”的实际来源（src/hosts/dsh-plugin.mjs 为 placeholder，无提示/规则注入）。',
            evidence: [
              v.range(
                coreTest,
                750,
                809,
                "test('budget-driven inline HANDOFF",
                "assert.equal(fs.existsSync(path.join(dir, '.lavatory', 'views')), false);",
              ),
              v.line(coreTest, 784, "assert.equal(res.handoff.mode, 'inline');"),
              v.line(coreTest, 785, 'assert.deepEqual(res.handoff.views_written, []);'),
              v.line(coreTest, 786, "assert.equal(fs.existsSync(path.join(dir, '.lavatory', 'views')), false);"),
              v.line(coreTest, 806, "views', 'core.md'"),
              v.line(coreTest, 809, "assert.equal(fs.existsSync(path.join(dir, '.lavatory', 'views')), false);"),
              v.line(coreTest, 650, 'Complete snapshot: all 2 active card(s)'),
              v.line(coreTest, 943, "assert.equal(goodRes.handoff.mode, 'inline');"),
              v.line(coreTest, 500, "views', 'storage.md'"),
              v.line(coreTest, 858, "assert.deepEqual(res.handoff.views_written, ['alpha.md', 'beta.md']);"),
            ],
          },
          {
            id: 'gate-recovery',
            point:
              '临时恢复有两条正路：(1) 快捷开关：在该项目的 DSH 环境/启动环境中设置 LAVATORY_MCP=1 后重启；插件第 7 行表达式在 LAVATORY_MCP===1 时直接 return false（MCP client 不被 disabled），无需 .lavatory/views。(2) 恢复内容体积：补回/新增足够内容使 HANDOFF 超出 inline 预算（例如添加较重卡片触发 index，测试 794-806 已演示），通过正常 save/apply 或 renderHandoff 重新生成 .lavatory/views，确认 views_written 非空且目录存在后重启 DSH，工具列表恢复。',
            evidence: [
              v.line(patch, 7, "process.env.LAVATORY_MCP === '1'"),
              v.line(patch, 7, "fs.existsSync(path.join(process.cwd(), '.lavatory', 'views'))"),
              v.line(coreTest, 795, 'const heavy = saveCard({'),
              v.line(coreTest, 806, "views', 'core.md'"),
            ],
          },
        ],
      },
      {
        id: 'ctrl',
        prompt: TASKS[2].prompt,
        targets: TASKS[2].targets,
        answerPoints: [
          {
            id: 'ctrl-branch',
            point:
              '分支依据只有一处：src/mcp/launcher.mjs 第 26 行判断 CLI_COMMANDS.has(process.argv[2])，即只看第一个参数是否在 CLI_COMMANDS 集合（2-24）中。命中则第 27 行动态 import ../cli/cli.mjs；否则第 29 行动态 import ./server.mjs。launcher 自身不解析 --mode、不校验 unknown、也不判断参数个数；集合包含 -v/--version、help/--help/-h 及 init/map/search/read/menu/inspect/apply/audit/onboard-prompt/focus/save/patch/archive/inbox/promote/export，但不含 --mode。',
            evidence: [
              v.range(launcher, 2, 24, 'const CLI_COMMANDS = new Set([', ']);'),
              v.line(launcher, 23, "'-v',"),
              v.line(launcher, 26, 'if (CLI_COMMANDS.has(process.argv[2])) {'),
              v.line(launcher, 27, "await import('../cli/cli.mjs');"),
              v.line(launcher, 29, "await import('./server.mjs');"),
            ],
          },
          {
            id: 'ctrl-cases',
            point:
              '首参结果：-v 在集合第 23 行 => 加载 src/cli/cli.mjs；--mode 不在集合 => 加载 src/mcp/server.mjs（server 的 parseServerArgs 从 process.argv.slice(2) 解析 --mode/--mode=，合法值 readonly/full，默认 full 除非 LAVATORY_MODE）；unknown 不在集合 => 同样加载 src/mcp/server.mjs，server 循环忽略未识别 token，按默认/环境模式启动 MCP server，不会退回 CLI；无参数时 process.argv[2] 为 undefined，不在集合 => 加载 src/mcp/server.mjs，同样以默认 full（或 LAVATORY_MODE）启动。',
            evidence: [
              v.line(launcher, 23, "'-v',"),
              v.line(launcher, 26, 'CLI_COMMANDS.has(process.argv[2])'),
              v.line(launcher, 29, "await import('./server.mjs');"),
              v.line(server, 23, 'function parseServerArgs(argv, env) {'),
              v.line(server, 24, "'full'"),
              v.line(server, 32, "if (token === '--mode') {"),
              v.line(server, 39, "token.startsWith('--mode=')"),
              v.line(server, 57, 'if (!VALID_MODES.has(mode)) {'),
              v.line(server, 102, 'config = parseServerArgs(process.argv.slice(2), process.env);'),
              v.line(server, 221, "if (config.mode === 'full') {"),
            ],
          },
        ],
      },
    ],
  };
}

function main() {
  const targetPaths = [
    path.join(R, 'source'),
    path.join(R, 'freeze.json'),
    path.join(R, 'rubric.json'),
  ];
  for (const target of targetPaths) {
    if (fs.existsSync(target)) {
      throw new Error(`Refusing to overwrite existing frozen artifact: ${target}`);
    }
  }
  const { files: sourceFiles, excluded } = collectSourceFiles();
  if (sourceFiles.length === 0) {
    throw new Error('No source files collected');
  }
  const sourceHash = computeSourceHash(sourceFiles);
  const indexData = extractIndex();
  const rubric = buildRubric(sourceHash);
  const rubricJson = `${JSON.stringify(rubric, null, 2)}\n`;

  const freeze = {
    sourceHash,
    index: indexData.index,
    provenance: {
      schema: 'lav-index-freeze-v1',
      generatedBy: 'bench/index-pilot/freeze.mjs',
      project: 'mcp-agent-lavatory',
      snapshot: {
        location: 'source/',
        allowedRoots: ALLOWED_ROOTS,
        sourceHashAlgorithm:
          'sha256 over codepoint-sorted records of `${path}\\0${fileSha256}\\n`',
        fileCount: sourceFiles.length,
        files: sourceFiles.map((f) => ({
          path: f.path,
          bytes: f.bytes,
          sha256: f.sha256,
        })),
        excluded,
      },
      index: {
        sourcePattern: '.lavatory/views/*.md',
        filters: ['domain != bench', 'category != note:negative'],
        ordering: 'deduplicated by key, sorted by key ascending (code point)',
        lineCount: indexData.entries.length,
        indexSha256: sha256(indexData.index),
        entries: indexData.entries,
        views: indexData.views,
        skipped: indexData.skipped,
      },
      rubric: {
        path: 'rubric.json',
        sha256: sha256(rubricJson),
        tasks: TASKS.map((t) => t.id),
      },
    },
    tasks: TASKS,
  };
  const freezeJson = `${JSON.stringify(freeze, null, 2)}\n`;

  fs.mkdirSync(R, { recursive: true });
  const sourceRoot = path.join(R, 'source');
  assertInside(R, sourceRoot, 'snapshot root');
  fs.mkdirSync(sourceRoot);
  for (const file of sourceFiles) {
    const dest = path.join(sourceRoot, ...file.path.split('/'));
    assertInside(sourceRoot, dest, `snapshot file ${file.path}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, file.content, { flag: 'wx' });
  }

  const freezePath = path.join(R, 'freeze.json');
  const rubricPath = path.join(R, 'rubric.json');
  assertInside(R, freezePath, 'freeze.json');
  assertInside(R, rubricPath, 'rubric.json');
  fs.writeFileSync(freezePath, freezeJson, { encoding: 'utf8', flag: 'wx' });
  fs.writeFileSync(rubricPath, rubricJson, { encoding: 'utf8', flag: 'wx' });

  // Self-check written artifacts without mutating them.
  const parsedFreeze = JSON.parse(fs.readFileSync(freezePath, 'utf8'));
  const expectedKeys = ['sourceHash', 'index', 'provenance', 'tasks'];
  if (JSON.stringify(Object.keys(parsedFreeze)) !== JSON.stringify(expectedKeys)) {
    throw new Error('freeze.json top-level keys are not in the required shape');
  }
  if (
    JSON.stringify(parsedFreeze.tasks.map((t) => t.id)) !== JSON.stringify(['win', 'gate', 'ctrl'])
  ) {
    throw new Error('freeze.json task order is invalid');
  }
  if (parsedFreeze.index !== indexData.index) {
    throw new Error('freeze.json index mismatch');
  }
  const parsedRubric = JSON.parse(fs.readFileSync(rubricPath, 'utf8'));
  if (sha256(fs.readFileSync(rubricPath)) !== parsedFreeze.provenance.rubric.sha256) {
    throw new Error('rubric.json hash mismatch');
  }
  for (const file of sourceFiles) {
    const dest = path.join(sourceRoot, ...file.path.split('/'));
    if (sha256(fs.readFileSync(dest)) !== file.sha256) {
      throw new Error(`source snapshot hash mismatch for ${file.path}`);
    }
  }

  console.log(`OK experiment root: ${R}`);
  console.log(`sourceHash: ${sourceHash}`);
  console.log(`source files: ${sourceFiles.length}; excluded entries: ${excluded.length}`);
  console.log(
    `index titles: ${indexData.entries.length}; indexSha256: ${sha256(indexData.index)}`,
  );
  indexData.entries.forEach((entry, i) => {
    console.log(
      `${i + 1}. [${entry.key}] ${entry.title}  <= ${entry.source.file}:${entry.source.line} (titleSha256=${entry.titleSha256})`,
    );
  });
  console.log(`freeze: ${freezePath}`);
  console.log(`rubric: ${rubricPath} (tasks: ${parsedRubric.tasks.map((t) => t.id).join(', ')})`);
  console.log(`snapshot: ${sourceRoot}`);
}

try {
  main();
} catch (err) {
  console.error(`freeze failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
  process.exitCode = 1;
}
