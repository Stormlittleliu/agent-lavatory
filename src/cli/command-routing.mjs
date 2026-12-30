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
  'jot',
  'show',
  'features',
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

export function findLeadingCommandIndex(args, { allowEmptyWorkspace = false } = {}) {
  if (!Array.isArray(args)) return -1;
  let i = 0;
  while (i < args.length) {
    const token = args[i];
    if (typeof token !== 'string') return -1;
    if (token === '--mode' || token.startsWith('--mode=')) {
      return -1;
    }
    if (token === '--workspace') {
      if (i + 1 >= args.length) return -1;
      const value = args[i + 1];
      if (typeof value !== 'string' || value.startsWith('-')) return -1;
      i += 2;
      continue;
    }
    if (token.startsWith('--workspace=')) {
      const value = token.slice('--workspace='.length);
      if (value.length === 0 && !allowEmptyWorkspace) return -1;
      i += 1;
      continue;
    }
    if (token === '--json' || token === '--json=true' || token === '--json=false') {
      i += 1;
      continue;
    }
    return i;
  }
  return -1;
}

export function findShowCommandIndex(args) {
  const index = findLeadingCommandIndex(args, { allowEmptyWorkspace: true });
  return index !== -1 && args[index] === 'show' ? index : -1;
}

export function shouldRouteToCli(argv) {
  if (!Array.isArray(argv) || argv.length === 0) return false;
  const first = argv[0];
  if (typeof first === 'string' && !first.startsWith('-')) {
    return true;
  }

  const commandIndex = findLeadingCommandIndex(argv);
  return commandIndex !== -1 && CLI_COMMANDS.has(argv[commandIndex]);
}
