// Shared helpers for the JDF tools. No dependencies.
import fs from 'node:fs';
import path from 'node:path';

export const SECRETS_FILE = process.env.JDF_ENV_FILE || 'C:\\Users\\Brand\\.jdf\\jdf.env';
export const REPO = process.env.JDF_REPO || fs.readFileSync(new URL('../code-repo.txt', import.meta.url), 'utf8').trim();
export const STAGING_URL = 'https://jdf-preview.vercel.app';
export const VERCEL_SCOPE = 'brandonostfeld2-alts-projects';

// KEY=VALUE per line. Lines starting with # are comments. The value is everything after the first "=".
export function loadEnv(file = SECRETS_FILE) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 1) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

export function need(env, ...names) {
  const missing = names.filter((n) => !env[n]);
  if (missing.length) {
    console.error('Missing in ' + SECRETS_FILE + ': ' + missing.join(', '));
    process.exit(1);
  }
}

export const repoPath = (...p) => path.join(REPO, ...p);
