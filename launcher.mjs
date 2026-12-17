#!/usr/bin/env node

import { preferredEnvValue, resolveProject } from './project.mjs';

const explicitProject = preferredEnvValue(process.env, 'LAVATORY_PROJECT', 'PROJECT_DOCS_PROJECT');
if (explicitProject === undefined) {
  process.env.LAVATORY_PROJECT = resolveProject({ cwd: process.cwd(), env: process.env });
  process.env.LAVATORY_PROJECT_SOURCE = 'cwd';
} else {
  delete process.env.LAVATORY_PROJECT_SOURCE;
}

await import('./server.mjs');
