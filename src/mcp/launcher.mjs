#!/usr/bin/env node
import { shouldRouteToCli } from '../cli/command-routing.mjs';

const args = process.argv.slice(2);

if (shouldRouteToCli(args)) {
  await import('../cli/cli.mjs');
} else {
  await import('./server.mjs');
}
