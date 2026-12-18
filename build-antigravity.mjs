#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMain } from './src/hosts/build-antigravity.mjs';
export * from './src/hosts/build-antigravity.mjs';

function isDirect() {
  if (!process.argv[1]) return false;
  try {
    const a = realpathSync.native(path.resolve(process.argv[1]));
    const b = realpathSync.native(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

if (isDirect()) {
  await runMain();
}
