// Deleting or editing a published step would invalidate existing ledgers.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

const dir = 'apps/desktop/src-tauri/src/core/database/migrations';
const scripts = readdirSync(dir)
  .filter((file) => file.endsWith('.sql'))
  .sort();
const registered = [
  ...readFileSync(dir + '/mod.rs', 'utf8').matchAll(/include_str!\(\s*"([^"]+\.sql)"\s*,?\s*\)/g),
].map((match) => match[1]);
if (
  !scripts.length ||
  scripts.length !== registered.length ||
  scripts.some(
    (name, i) => name !== String(i + 1).padStart(3, '0') + '.sql' || name !== registered[i],
  )
) {
  throw new Error('Number Core migrations consecutively and register each script once in order.');
}
const [base] = process.argv.slice(2);
if (!base) process.exit(0);
if (!/^[a-f0-9]{40}$/.test(base)) throw new Error('Expected a git commit SHA.');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const files = git('ls-tree', '-r', '--name-only', base, dir).split('\n');
for (const path of files.filter((name) => name.endsWith('.sql'))) {
  const previous = git('show', base + ':' + path);
  if (readFileSync(path, 'utf8').replaceAll('\r\n', '\n') !== previous.replaceAll('\r\n', '\n'))
    throw new Error('Append a new migration instead of editing ' + path);
}
