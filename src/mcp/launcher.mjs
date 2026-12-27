#!/usr/bin/env node
const CLI_COMMANDS = new Set([
  'init',
  'doctor',
  'rebuild',
  'map',
  'search',
  'read',
  'menu',
  'inspect',
  'apply',
  'prep',
  'audit',
  'onboard-prompt',
  'focus',
  'save',
  'patch',
  'archive',
  'inbox',
  'promote',
  'export',
  'help',
  '--help',
  '-h',
  '--version',
  '-v',
]);

const firstArg = process.argv[2];
const args = process.argv.slice(2);
const isPositionalCommand = typeof firstArg === 'string' && !firstArg.startsWith('-');

function hasCliCommand(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--workspace' || token === '--mode') {
      i += 1;
      continue;
    }
    if (token.startsWith('--workspace=') || token.startsWith('--mode=')) continue;
    if (CLI_COMMANDS.has(token)) return true;
  }
  return false;
}

if (isPositionalCommand || hasCliCommand(args)) {
  await import('../cli/cli.mjs');
} else {
  await import('./server.mjs');
}
