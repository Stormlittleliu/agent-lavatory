#!/usr/bin/env node
import { runEngineCli } from '../core/lav-engine.mjs';
import { PACKAGE_NAME, PACKAGE_VERSION } from '../core/version.mjs';

const argv = process.argv.slice(2);
const dashDash = argv.indexOf('--');
const preDash = dashDash === -1 ? argv : argv.slice(0, dashDash);

function findShowCommandIndex(args) {
  let i = 0;
  while (i < args.length) {
    const token = args[i];
    if (token === '--workspace') {
      if (i + 1 >= args.length) return -1;
      const value = args[i + 1];
      if (typeof value !== 'string' || value.startsWith('-')) return -1;
      i += 2;
      continue;
    }
    if (token.startsWith('--workspace=')) {
      i += 1;
      continue;
    }
    break;
  }
  return args[i] === 'show' ? i : -1;
}

const showIndex = findShowCommandIndex(preDash);

if (preDash[0] === '--version' || preDash[0] === '-v') {
  process.stdout.write(`${PACKAGE_NAME} ${PACKAGE_VERSION}\n`);
  process.exitCode = 0;
} else if (showIndex !== -1) {
  const { runShow } = await import('./show.mjs');
  process.exitCode = await runShow(argv, { commandIndex: showIndex });
} else {
  process.exitCode = runEngineCli(argv);
}
