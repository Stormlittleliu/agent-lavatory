import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderHtml } from './show-html.mjs';

const DEFAULT_GRACE_MS = 150;

function normalizePath(targetPath, platform = process.platform) {
  const resolved = path.resolve(targetPath);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function safeRealpath(targetPath) {
  try {
    return realpathSync.native(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function findEnclosingProjectRoot(startDir) {
  let current = safeRealpath(startDir);
  while (true) {
    if (existsSync(path.join(current, '.git')) || existsSync(path.join(current, '.lavatory'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function isPathInside(candidatePath, parentPath, platform = process.platform) {
  const normCandidate = normalizePath(candidatePath, platform);
  const normParent = normalizePath(parentPath, platform);
  const rel = path.relative(normParent, normCandidate);
  const isParentEscape = rel === '..' || rel.startsWith(`..${path.sep}`);
  return rel === '' || (!isParentEscape && !path.isAbsolute(rel));
}

export function resolveSafeTempRoot({ tempRoot, workspace, platform = process.platform } = {}) {
  const rawTemp = typeof tempRoot === 'string' && tempRoot.length > 0 ? tempRoot : os.tmpdir();
  let realTemp;
  try {
    const lst = lstatSync(rawTemp);
    if (!lst.isDirectory() && !lst.isSymbolicLink()) {
      return { ok: false, code: 'UNSAFE_TEMP_DIR', error: 'OS 临时目录不是有效目录。' };
    }
    realTemp = realpathSync.native(rawTemp);
    const st = statSync(realTemp);
    if (!st.isDirectory()) {
      return { ok: false, code: 'UNSAFE_TEMP_DIR', error: 'OS 临时目录不是有效目录。' };
    }
  } catch {
    return { ok: false, code: 'UNSAFE_TEMP_DIR', error: 'OS 临时目录不存在或不可访问。' };
  }

  const forbiddenRoots = [];
  if (typeof workspace === 'string' && workspace.length > 0) {
    const realWs = safeRealpath(workspace);
    forbiddenRoots.push(realWs);
    const projectRoot = findEnclosingProjectRoot(realWs);
    if (projectRoot) forbiddenRoots.push(projectRoot);
  }
  const cwdReal = safeRealpath(process.cwd());
  forbiddenRoots.push(cwdReal);
  const cwdProjectRoot = findEnclosingProjectRoot(cwdReal);
  if (cwdProjectRoot) forbiddenRoots.push(cwdProjectRoot);

  for (const root of forbiddenRoots) {
    if (isPathInside(realTemp, root, platform)) {
      return {
        ok: false,
        code: 'UNSAFE_TEMP_DIR',
        error: '安全拒绝：临时目录必须位于项目或仓库目录之外。',
      };
    }
  }

  if (findEnclosingProjectRoot(realTemp)) {
    return {
      ok: false,
      code: 'UNSAFE_TEMP_DIR',
      error: '安全拒绝：临时目录不能位于 Git 仓库或 .lavatory 项目目录内。',
    };
  }

  return { ok: true, tempRoot: realTemp };
}

function resolveWindowsRundll32(env = process.env) {
  const systemRoot = env?.SystemRoot || env?.SYSTEMROOT || env?.windir || 'C:\\Windows';
  return path.win32.join(systemRoot, 'System32', 'rundll32.exe');
}

export function buildOpenCommand(filePath, platform = process.platform, { env = process.env } = {}) {
  if (platform === 'win32') {
    return {
      ok: true,
      command: resolveWindowsRundll32(env),
      args: ['url.dll,FileProtocolHandler', filePath],
    };
  }
  if (platform === 'darwin') {
    return {
      ok: true,
      command: 'open',
      args: [filePath],
    };
  }
  if (platform === 'linux') {
    return {
      ok: true,
      command: 'xdg-open',
      args: [filePath],
    };
  }
  return {
    ok: false,
    code: 'UNSUPPORTED_PLATFORM',
    error: `当前平台 (${platform}) 不支持自动打开浏览器，请手动打开报告文件: ${filePath}`,
    filePath,
  };
}

function writePrivateHtmlFile(html, tempRoot) {
  const dirName = `lavatory-show-${randomBytes(16).toString('hex')}`;
  const dirPath = path.join(tempRoot, dirName);
  mkdirSync(dirPath, { recursive: false, mode: 0o700 });
  chmodSync(dirPath, 0o700);

  const filePath = path.join(dirPath, 'report.html');
  writeFileSync(filePath, html, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  chmodSync(filePath, 0o600);
  return filePath;
}

function launchLocalFile(
  command,
  args,
  filePath,
  { spawnFn = spawn, graceMs = DEFAULT_GRACE_MS, cwd = path.dirname(filePath) } = {},
) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnFn(command, args, {
        cwd,
        detached: true,
        stdio: 'ignore',
        shell: false,
        windowsHide: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      resolve({
        ok: false,
        code: 'OPEN_FAILED',
        error: `无法启动浏览器打开报告 (${msg})，请手动打开报告文件: ${filePath}`,
        filePath,
      });
      return;
    }

    if (!child || typeof child.once !== 'function') {
      resolve({
        ok: false,
        code: 'OPEN_FAILED',
        error: `浏览器启动器返回值无效，请手动打开报告文件: ${filePath}`,
        filePath,
      });
      return;
    }

    let settled = false;
    let timer;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (typeof child.removeListener === 'function') {
        child.removeListener('error', onError);
        child.removeListener('exit', onExit);
      }
      resolve(result);
    };

    const onError = (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      finish({
        ok: false,
        code: 'OPEN_FAILED',
        error: `无法打开浏览器 (${msg})，请手动打开报告文件: ${filePath}`,
        filePath,
      });
    };

    const onExit = (code, signal) => {
      if (code === 0 && !signal) {
        finish({ ok: true, filePath, command, args });
      } else {
        finish({
          ok: false,
          code: 'OPEN_FAILED',
          error: `浏览器启动器异常退出 (code=${code ?? 'null'}, signal=${signal ?? 'null'})，请手动打开报告文件: ${filePath}`,
          filePath,
        });
      }
    };

    child.once('error', onError);
    child.once('exit', onExit);

    const delay = typeof graceMs === 'number' && graceMs >= 0 ? graceMs : DEFAULT_GRACE_MS;
    timer = setTimeout(() => {
      try {
        if (typeof child.unref === 'function') child.unref();
      } catch {
        // Ignore unref errors on mock objects.
      }
      finish({ ok: true, filePath, command, args });
    }, delay);
  });
}

export async function openHtmlReport(
  report,
  {
    workspace,
    tempRoot,
    platform = process.platform,
    render = renderHtml,
    spawnFn = spawn,
    graceMs = DEFAULT_GRACE_MS,
  } = {},
) {
  if (!report || typeof report !== 'object' || report.ok !== true) {
    return { ok: false, code: 'INVALID_REPORT', error: '无效的报告对象，无法生成 HTML。' };
  }

  const safeTemp = resolveSafeTempRoot({ tempRoot, workspace, platform });
  if (!safeTemp.ok) {
    return safeTemp;
  }

  let html;
  try {
    html = render(report);
  } catch (err) {
    return {
      ok: false,
      code: 'HTML_RENDER_ERROR',
      error: `生成 HTML 报告失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (typeof html !== 'string' || html.length === 0) {
    return { ok: false, code: 'INVALID_HTML_OUTPUT', error: 'renderHtml 必须返回非空字符串。' };
  }

  let filePath;
  try {
    filePath = writePrivateHtmlFile(html, safeTemp.tempRoot);
  } catch (err) {
    return {
      ok: false,
      code: 'TEMP_WRITE_ERROR',
      error: `写入临时报告文件失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const cmd = buildOpenCommand(filePath, platform);
  if (!cmd.ok) {
    return cmd;
  }

  return launchLocalFile(cmd.command, cmd.args, filePath, { spawnFn, graceMs });
}
