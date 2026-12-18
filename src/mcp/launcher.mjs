#!/usr/bin/env node

import { resolveLocalProject } from '../core/local-project.mjs';
import { preferredEnvValue, resolveProject } from '../core/project.mjs';

const local = resolveLocalProject({ cwd: process.cwd(), env: process.env });
if (local) {
  process.env.LAVATORY_PROJECT = local.project;
  delete process.env.LAVATORY_PROJECT_SOURCE;
} else {
  const explicitProject = preferredEnvValue(process.env, 'LAVATORY_PROJECT', 'PROJECT_DOCS_PROJECT');
  if (explicitProject === undefined) {
    process.env.LAVATORY_PROJECT = resolveProject({ cwd: process.cwd(), env: process.env });
    process.env.LAVATORY_PROJECT_SOURCE = 'cwd';
  } else {
    delete process.env.LAVATORY_PROJECT_SOURCE;
  }
}

await import('./server.mjs');
