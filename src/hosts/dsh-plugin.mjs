import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDshResidueObserver } from '../../dsh-residue-observer/index.js';

const BUNDLED_SKILL_RANK = 600;
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PROVIDER_NAME = 'mcp-agent-lavatory';
const SKILLS_ROOT = fileURLToPath(new URL('../../skills/', import.meta.url));

export const name = 'mcp-agent-lavatory';
export const inject = [];

function unquoteScalar(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return trimmed
        .slice(1, -1)
        .replace(/\\(["\\ntr])/g, (_, ch) => {
          if (ch === 'n') return '\n';
          if (ch === 't') return '\t';
          if (ch === 'r') return '\r';
          return ch;
        });
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed.slice(1, -1).replace(/''/g, "'");
    }
  }
  return trimmed;
}

function parseScalar(value) {
  const trimmed = value.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  return unquoteScalar(trimmed);
}

function findClosingFrontmatter(raw, start) {
  let lineStart = start;
  while (lineStart <= raw.length) {
    const nextNewline = raw.indexOf('\n', lineStart);
    const lineEnd = nextNewline < 0 ? raw.length : nextNewline;
    if (raw.slice(lineStart, lineEnd).replace(/\r$/, '') === '---') {
      return { start: lineStart, bodyStart: nextNewline < 0 ? raw.length : nextNewline + 1 };
    }
    if (nextNewline < 0) return undefined;
    lineStart = nextNewline + 1;
  }
  return undefined;
}

function parseFrontmatter(raw) {
  const firstLineEnd = raw.indexOf('\n');
  if (firstLineEnd < 0) return undefined;
  if (raw.slice(0, firstLineEnd).replace(/\r$/, '') !== '---') return undefined;
  const start = firstLineEnd + 1;
  const closing = findClosingFrontmatter(raw, start);
  if (closing === undefined) return undefined;
  const yamlBlock = raw.slice(start, closing.start);
  const data = {};
  for (const rawLine of yamlBlock.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    data[match[1]] = parseScalar(match[2]);
  }
  return { data, body: raw.slice(closing.bodyStart) };
}

function parseSkill(raw, directory, skillFile) {
  const parsed = parseFrontmatter(raw);
  if (parsed === undefined) return undefined;
  const { data, body } = parsed;
  const skillName = typeof data.name === 'string' ? data.name.trim() : undefined;
  const description = typeof data.description === 'string' ? data.description.trim() : undefined;
  if (!skillName || !description) {
    throw new Error(`${PROVIDER_NAME}: ${skillFile} frontmatter requires name and description`);
  }
  if (!SKILL_NAME_RE.test(skillName)) {
    throw new Error(`${PROVIDER_NAME}: invalid skill name "${skillName}"`);
  }
  return {
    name: skillName,
    description,
    invocation: {
      modelInvocable: data['disable-model-invocation'] !== true,
      userInvocable: data['user-invocable'] !== false,
    },
    provider: PROVIDER_NAME,
    source: 'bundled',
    resourceBase: { kind: 'directory', path: directory },
    rank: BUNDLED_SKILL_RANK,
    locator: skillFile,
    path: skillFile,
    content: body.trim(),
  };
}

async function loadSkills(signal) {
  const entries = await readdir(SKILLS_ROOT, { withFileTypes: true, signal });
  const skills = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    signal?.throwIfAborted?.();
    const directory = join(SKILLS_ROOT, entry.name);
    const skillFile = join(directory, 'SKILL.md');
    const parsed = parseSkill(await readFile(skillFile, 'utf8'), directory, skillFile);
    if (parsed !== undefined) skills.push(parsed);
  }
  return skills.sort((left, right) => left.name.localeCompare(right.name));
}

function toCandidate(skill) {
  return {
    name: skill.name,
    description: skill.description,
    invocation: skill.invocation,
    provider: skill.provider,
    source: skill.source,
    resourceBase: skill.resourceBase,
    rank: skill.rank,
    locator: skill.locator,
    path: skill.path,
  };
}

function toDefinition(skill) {
  return {
    name: skill.name,
    description: skill.description,
    invocation: skill.invocation,
    provider: skill.provider,
    source: skill.source,
    resourceBase: skill.resourceBase,
    rank: skill.rank,
    locator: skill.locator,
    path: skill.path,
    content: skill.content,
  };
}

function createSkillProvider() {
  return {
    name: PROVIDER_NAME,
    async list(options) {
      options?.signal?.throwIfAborted?.();
      const listed = await loadSkills(options?.signal);
      options?.signal?.throwIfAborted?.();
      return listed.map(toCandidate);
    },
    async get(candidate, options) {
      options?.signal?.throwIfAborted?.();
      const targetName = typeof candidate === 'string' ? candidate : candidate?.name;
      if (typeof targetName !== 'string' || targetName.length === 0) {
        return undefined;
      }
      const listed = await loadSkills(options?.signal);
      options?.signal?.throwIfAborted?.();
      const skill = listed.find((entry) => entry.name === targetName);
      return skill === undefined ? undefined : toDefinition(skill);
    },
  };
}

function toDisposer(handle) {
  if (typeof handle === 'function') return handle;
  if (handle && typeof handle.dispose === 'function') {
    return () => handle.dispose();
  }
  return null;
}

/**
 * DSH/Cordis native plugin entry: mounts the passive fail-closed residue
 * observer on session/event (when ctx.on is available) and contributes the
 * bundled skills while the optional `skills` service is available.
 *
 * Cordis service properties are guarded reads: `ctx.skills` throws unless the
 * reading fiber declared `skills` in its inject. The top-level fiber must not
 * depend on `skills` because the observer works without a skill registry and
 * the service may mount later or be replaced. `ctx.inject(['skills'], ...)` is
 * the public Cordis pattern for an optional dependency: it runs the callback
 * only when the service exists, re-runs it after a replacement, and disposes
 * the callback's returned cleanup when the service or this plugin unloads.
 */
export function apply(ctx, config = {}) {
  const observer = createDshResidueObserver(config ?? {});
  let off = null;
  if (ctx && typeof ctx.on === 'function') {
    off = ctx.on('session/event', (session, event) => {
      observer.handleSessionEvent(session, event);
    });
  }

  let skillCleanup = null;
  let injectCleanup = null;
  let disposed = false;

  function mountSkills(skillsService) {
    if (!skillsService || typeof skillsService.registerProvider !== 'function') {
      return null;
    }
    const registered = toDisposer(skillsService.registerProvider(createSkillProvider));
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      try {
        registered?.();
      } catch {
      }
      if (skillCleanup === release) {
        skillCleanup = null;
      }
    };
    skillCleanup = release;
    return release;
  }

  // Read the service only from the child context that declared `skills`.
  // Never touch `ctx.skills` here: an undeclared read throws on the real
  // Cordis context proxy and used to make the whole plugin entry fail.
  if (ctx && typeof ctx.inject === 'function') {
    const injectHandle = ctx.inject(['skills'], (scopedCtx) => {
      if (disposed) return undefined;
      return mountSkills(scopedCtx?.skills) ?? undefined;
    });
    injectCleanup = toDisposer(injectHandle);
  }

  return () => {
    if (disposed) return;
    disposed = true;
    try {
      if (typeof off === 'function') off();
    } catch {
    }
    try {
      observer.close();
    } catch {
    }
    const stopInjection = injectCleanup;
    const releaseSkills = skillCleanup;
    injectCleanup = null;
    skillCleanup = null;
    try {
      stopInjection?.();
    } catch {
    }
    // Cordis runs the callback's returned cleanup when the injected child
    // fiber unloads. Calling it here as well covers plain/non-Cordis contexts
    // and synchronous teardown; the release function is idempotent.
    try {
      releaseSkills?.();
    } catch {
    }
    off = null;
  };
}
