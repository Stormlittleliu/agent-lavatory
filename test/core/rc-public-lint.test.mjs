import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  initWorkspace,
  readMap,
  saveCard,
  applyBatch,
  promoteRestaurant,
} from '../../src/core/lav-engine.mjs';

const SECRET_TOKEN = 'sk-1234567890abcdef';
const WIN_USER_PATH = 'C:\\Users\\alice\\secret.txt';

function makeTempDir(prefix = 'lav-rc-privacy-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runCli(dir, args, input) {
  const shim = path.join(dir, '.lavatory', 'tools', 'lav.mjs');
  return spawnSync(process.execPath, [shim, ...args], {
    cwd: dir,
    encoding: 'utf8',
    input,
  });
}

function collectRestaurantText(dir) {
  const restaurantDir = path.join(dir, '.restaurant');
  if (!fs.existsSync(restaurantDir)) return '';
  const chunks = [];
  const walk = (cur) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        chunks.push(fs.readFileSync(full, 'utf8'));
      }
    }
  };
  walk(restaurantDir);
  return chunks.join('\n');
}

function assertNoLeakInRestaurant(dir, sensitiveValues) {
  const text = collectRestaurantText(dir);
  for (const val of sensitiveValues) {
    assert.equal(text.includes(val), false, `Sensitive value leaked into .restaurant/: ${val}`);
  }
}

test('apply --strict rejects sensitive waypoints (secret token and Windows user path) with zero DB writes', () => {
  const cases = [
    {
      name: 'secret token in waypoints',
      waypoint: SECRET_TOKEN,
      expectedCode: 'SECRET_TOKEN',
    },
    {
      name: 'Windows user path in waypoints',
      waypoint: WIN_USER_PATH,
      expectedCode: 'ABS_WINDOWS_PATH',
    },
  ];

  for (const tc of cases) {
    const dir = makeTempDir('lav-rc-priv-apply-');
    try {
      initWorkspace({
        workspace: dir,
        projectId: 'priv-apply',
        projectSummary: 'Clean project summary',
        domains: { core: 'Core domain' },
      });

      const payload = {
        cards: [
          {
            key: 'sensitive-wp-card',
            category: 'concept',
            domain: 'core',
            title: 'Clean title',
            summary: 'Clean summary without sensitive strings.',
            body: 'Clean decoupled body.',
            waypoints: [tc.waypoint],
          },
        ],
        focus: { summary: 'Should NOT commit on strict failure' },
      };

      const cli = runCli(dir, ['apply', '--stdin', '--strict', '--json'], JSON.stringify(payload));
      assert.equal(cli.status, 1, tc.name);
      const json = JSON.parse(cli.stdout);
      assert.equal(json.ok, false, tc.name);
      assert.equal(json.code, 'QUALITY_GATE_FAILED', tc.name);
      assert.ok(
        json.findings.some((f) => f.field === 'waypoints' && f.code === tc.expectedCode),
        `Expected ${tc.expectedCode} on waypoints for ${tc.name}, got: ${JSON.stringify(json.findings)}`,
      );

      assert.equal(readMap({ workspace: dir }).active_non_focus, 0, tc.name);
      assert.equal(readMap({ workspace: dir }).focus, null, tc.name);
      assert.equal(fs.existsSync(path.join(dir, '.restaurant')), false, tc.name);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('promote --apply blocks promotable cards with sensitive waypoints and leaks nothing to .restaurant/', () => {
  const cases = [
    {
      name: 'secret token in waypoints',
      waypoint: SECRET_TOKEN,
      expectedCode: 'SECRET_TOKEN',
    },
    {
      name: 'Windows user path in waypoints',
      waypoint: WIN_USER_PATH,
      expectedCode: 'ABS_WINDOWS_PATH',
    },
  ];

  for (const tc of cases) {
    const dir = makeTempDir('lav-rc-priv-promote-wp-');
    try {
      initWorkspace({
        workspace: dir,
        projectId: 'priv-promote-wp',
        projectSummary: 'Clean project summary',
        domains: { core: 'Core domain' },
      });

      // Seed a previously clean public menu so we also verify blocked promotion does not overwrite it with leaks.
      const cleanSeed = saveCard({
        workspace: dir,
        key: 'clean-seed',
        category: 'concept',
        domain: 'core',
        title: 'Clean Seed',
        summary: 'Safe public concept.',
        body: 'Safe baseline description.',
        promotable: true,
        expectedVersion: 0,
      });
      assert.equal(cleanSeed.ok, true);
      assert.equal(promoteRestaurant({ workspace: dir, apply: true }).ok, true);

      const saved = saveCard({
        workspace: dir,
        key: 'bad-wp-card',
        category: 'concept',
        domain: 'core',
        title: 'Concept with bad waypoint',
        summary: 'Summary is clean.',
        body: 'Body is clean.',
        waypoints: [tc.waypoint],
        promotable: true,
        expectedVersion: 0,
      });
      assert.equal(saved.ok, true);

      const res = promoteRestaurant({ workspace: dir, apply: true });
      assert.equal(res.ok, false, tc.name);
      assert.equal(res.code, 'PROMOTE_LINT_FAILED', tc.name);
      assert.ok(
        res.findings.some((f) => f.field === 'waypoints' && f.code === tc.expectedCode),
        `Expected ${tc.expectedCode} on waypoints for ${tc.name}, got: ${JSON.stringify(res.findings)}`,
      );

      const cli = runCli(dir, ['promote', '--apply', '--json']);
      assert.equal(cli.status, 1, tc.name);
      const cliJson = JSON.parse(cli.stdout);
      assert.equal(cliJson.ok, false, tc.name);
      assert.equal(cliJson.code, 'PROMOTE_LINT_FAILED', tc.name);
      assert.ok(
        cliJson.findings.some((f) => f.field === 'waypoints' && f.code === tc.expectedCode),
        `Expected CLI ${tc.expectedCode} on waypoints for ${tc.name}, got: ${JSON.stringify(cliJson.findings)}`,
      );

      assertNoLeakInRestaurant(dir, [tc.waypoint]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('promote --apply blocks promotion when meta.project_summary contains sensitive values and leaks nothing', () => {
  const cases = [
    {
      name: 'secret token in project_summary',
      projectSummary: `Service configured with ${SECRET_TOKEN}`,
      sensitive: SECRET_TOKEN,
      expectedCode: 'SECRET_TOKEN',
    },
    {
      name: 'Windows user path in project_summary',
      projectSummary: `Deployed from ${WIN_USER_PATH}`,
      sensitive: WIN_USER_PATH,
      expectedCode: 'ABS_WINDOWS_PATH',
    },
  ];

  for (const tc of cases) {
    const dir = makeTempDir('lav-rc-priv-summary-');
    try {
      initWorkspace({
        workspace: dir,
        projectId: 'priv-summary',
        projectSummary: tc.projectSummary,
        domains: { core: 'Core domain' },
      });

      const saved = saveCard({
        workspace: dir,
        key: 'clean-concept',
        category: 'concept',
        domain: 'core',
        title: 'Clean Concept',
        summary: 'Decoupled safe summary.',
        body: 'Decoupled safe body.',
        promotable: true,
        expectedVersion: 0,
      });
      assert.equal(saved.ok, true);

      const res = promoteRestaurant({ workspace: dir, apply: true });
      assert.equal(res.ok, false, tc.name);
      assert.equal(res.code, 'PROMOTE_LINT_FAILED', tc.name);
      assert.ok(
        res.findings.some((f) => f.code === tc.expectedCode && /project_summary/i.test(String(f.field))),
        `Expected ${tc.expectedCode} on project_summary for ${tc.name}, got: ${JSON.stringify(res.findings)}`,
      );

      const cli = runCli(dir, ['promote', '--apply', '--json']);
      assert.equal(cli.status, 1, tc.name);
      const cliJson = JSON.parse(cli.stdout);
      assert.equal(cliJson.ok, false, tc.name);
      assert.equal(cliJson.code, 'PROMOTE_LINT_FAILED', tc.name);

      assert.equal(fs.existsSync(path.join(dir, '.restaurant')), false, tc.name);
      assertNoLeakInRestaurant(dir, [tc.sensitive]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('promote --apply blocks promotion when meta.domains contains sensitive values and leaks nothing', () => {
  const cases = [
    {
      name: 'secret token in domains',
      domainDesc: `Auth uses ${SECRET_TOKEN}`,
      sensitive: SECRET_TOKEN,
      expectedCode: 'SECRET_TOKEN',
    },
    {
      name: 'Windows user path in domains',
      domainDesc: `Config at ${WIN_USER_PATH}`,
      sensitive: WIN_USER_PATH,
      expectedCode: 'ABS_WINDOWS_PATH',
    },
  ];

  for (const tc of cases) {
    const dir = makeTempDir('lav-rc-priv-domains-');
    try {
      initWorkspace({
        workspace: dir,
        projectId: 'priv-domains',
        projectSummary: 'Clean project summary',
        domains: { core: tc.domainDesc },
      });

      const saved = saveCard({
        workspace: dir,
        key: 'clean-concept',
        category: 'concept',
        domain: 'core',
        title: 'Clean Concept',
        summary: 'Decoupled safe summary.',
        body: 'Decoupled safe body.',
        promotable: true,
        expectedVersion: 0,
      });
      assert.equal(saved.ok, true);

      const res = promoteRestaurant({ workspace: dir, apply: true });
      assert.equal(res.ok, false, tc.name);
      assert.equal(res.code, 'PROMOTE_LINT_FAILED', tc.name);
      assert.ok(
        res.findings.some((f) => f.code === tc.expectedCode && /domain/i.test(String(f.field))),
        `Expected ${tc.expectedCode} on domains for ${tc.name}, got: ${JSON.stringify(res.findings)}`,
      );

      const cli = runCli(dir, ['promote', '--apply', '--json']);
      assert.equal(cli.status, 1, tc.name);
      const cliJson = JSON.parse(cli.stdout);
      assert.equal(cliJson.ok, false, tc.name);
      assert.equal(cliJson.code, 'PROMOTE_LINT_FAILED', tc.name);

      assert.equal(fs.existsSync(path.join(dir, '.restaurant')), false, tc.name);
      assertNoLeakInRestaurant(dir, [tc.sensitive]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('clean waypoints, project_summary, and domains pass apply --strict and promote --apply', () => {
  const dir = makeTempDir('lav-rc-priv-clean-');
  try {
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'entry.mjs'), 'export const SAFE_SYMBOL = true;\n', 'utf8');

    initWorkspace({
      workspace: dir,
      projectId: 'priv-clean',
      projectSummary: 'Safe public overview.',
      domains: { core: 'Core module overview' },
    });

    const applied = applyBatch({
      workspace: dir,
      strict: true,
      cards: [
        {
          key: 'safe-concept',
          category: 'concept',
          domain: 'core',
          title: 'Safe Concept',
          summary: 'Clean concept ready for promotion.',
          body: 'High-level decoupled description.',
          waypoints: ['src/entry.mjs', 'SAFE_SYMBOL'],
          promotable: true,
        },
      ],
    });
    assert.equal(applied.ok, true);
    assert.deepEqual(applied.quality_warnings, []);

    const promoted = promoteRestaurant({ workspace: dir, apply: true });
    assert.equal(promoted.ok, true);
    assert.equal(promoted.applied, true);

    const menu = fs.readFileSync(path.join(dir, '.restaurant', 'MENU.md'), 'utf8');
    const concept = fs.readFileSync(path.join(dir, '.restaurant', 'concepts', 'core.md'), 'utf8');
    assert.ok(menu.includes('Safe public overview.'));
    assert.ok(menu.includes('Core module overview'));
    assert.ok(concept.includes('SAFE_SYMBOL'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
