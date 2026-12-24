#!/usr/bin/env node
import { runEngineCli } from '../core/lav-engine.mjs';
import { PACKAGE_NAME, PACKAGE_VERSION } from '../core/version.mjs';

const argv = process.argv.slice(2);
const dashDash = argv.indexOf('--');
const preDash = dashDash === -1 ? argv : argv.slice(0, dashDash);

if (preDash[0] === '--version' || preDash[0] === '-v') {
  process.stdout.write(`${PACKAGE_NAME} ${PACKAGE_VERSION}\n`);
  process.exitCode = 0;
} else {
  process.exitCode = runEngineCli(argv);
}
