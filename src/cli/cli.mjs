#!/usr/bin/env node
import { findLeadingCommandIndex } from './command-routing.mjs';

const argv = process.argv.slice(2);
const dashDash = argv.indexOf('--');
const preDash = dashDash === -1 ? argv : argv.slice(0, dashDash);

if (preDash[0] === '--version' || preDash[0] === '-v') {
  const { PACKAGE_NAME, PACKAGE_VERSION } = await import('../core/version.mjs');
  process.stdout.write(`${PACKAGE_NAME} ${PACKAGE_VERSION}\n`);
  process.exitCode = 0;
} else {
  const commandIndex = findLeadingCommandIndex(preDash, { allowEmptyWorkspace: true });
  if (commandIndex !== -1 && preDash[commandIndex] === 'setup') {
    const { runSetup } = await import('./setup.mjs');
    process.exitCode = await runSetup(argv);
  } else if (commandIndex !== -1 && preDash[commandIndex] === 'show') {
    const { runShow } = await import('./show.mjs');
    process.exitCode = await runShow(argv, { commandIndex });
  } else if (commandIndex !== -1 && preDash[commandIndex] === 'features') {
    const { runFeatures } = await import('./features.mjs');
    process.exitCode = runFeatures(argv, { commandIndex });
  } else if (
    commandIndex !== -1 &&
    preDash[commandIndex] === 'help' &&
    preDash[commandIndex + 1] === 'features' &&
    commandIndex + 2 === preDash.length
  ) {
    const { formatFeaturesHelp } = await import('./features.mjs');
    process.stdout.write(`${formatFeaturesHelp()}\n`);
    process.exitCode = 0;
  } else if (
    commandIndex !== -1 &&
    (preDash[commandIndex] === '--help' ||
      preDash[commandIndex] === '-h' ||
      (preDash[commandIndex] === 'help' && commandIndex + 1 === preDash.length))
  ) {
    const { runEngineCli } = await import('../core/lav-engine.mjs');
    const exitCode = runEngineCli(argv);
    if (exitCode === 0 && !preDash.some((t) => t === '--json' || t === '--json=true')) {
      process.stdout.write(
        '\nFeature switches:\n  features [list|enable|disable|reset]  Manage global/local feature switches (`lavatory help features`)\n' +
          '  setup --workspace <git-root> --json   Initialize or verify local .lavatory/ memory without modifying host config\n',
      );
    }
    process.exitCode = exitCode;
  } else {
    const { runEngineCli } = await import('../core/lav-engine.mjs');
    process.exitCode = runEngineCli(argv);
  }
}
