#!/usr/bin/env node
const CLI_COMMANDS = new Set([
  'init',
  'map',
  'search',
  'read',
  'menu',
  'inspect',
  'apply',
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

if (CLI_COMMANDS.has(process.argv[2])) {
  await import('../cli/cli.mjs');
} else {
  await import('./server.mjs');
}
