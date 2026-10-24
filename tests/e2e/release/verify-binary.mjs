import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Tauri 2.12.4 patches exactly the first UNK bundle token to NSS before NSIS,
// then restores the original source binary. No arbitrary PE range is ignored.
// https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.12.4/crates/tauri-bundler/src/bundle.rs#L35-L89
// https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.12.4/crates/tauri-bundler/src/bundle.rs#L122-L201
const source = readFileSync(process.argv[2]);
const installed = readFileSync(process.argv[3]);
const unknown = Buffer.from('__TAURI_BUNDLE_TYPE_VAR_UNK');
const nsis = Buffer.from('__TAURI_BUNDLE_TYPE_VAR_NSS');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const count = (bytes, token) => {
  let result = 0;
  for (let offset = bytes.indexOf(token); offset !== -1; offset = bytes.indexOf(token, offset + 1))
    result++;
  return result;
};
assert.equal(source.length, installed.length, 'Installed executable length differs');
const result = {
  sourceSha256: digest(source),
  installedSha256: digest(installed),
  rawHashesEqual: source.equals(installed),
};
if (!result.rawHashesEqual) {
  assert.equal(count(source, unknown), 1, 'Expected exactly one unpatched source bundle marker');
  assert.equal(count(source, nsis), 0, 'Source unexpectedly contains an NSIS bundle marker');
  assert.equal(
    count(installed, unknown),
    0,
    'Installed executable still contains an unknown bundle marker',
  );
  assert.equal(count(installed, nsis), 1, 'Expected exactly one installed NSIS bundle marker');
  const offset = source.indexOf(unknown);
  assert.equal(installed.indexOf(nsis), offset, 'Bundle marker moved');
  const normalizedInstalled = Buffer.from(installed);
  unknown.copy(normalizedInstalled, offset);
  assert.ok(
    source.equals(normalizedInstalled),
    'Executable differs outside the single official UNK -> NSS marker',
  );
  result.permittedPatch = {
    offset,
    from: unknown.toString(),
    to: nsis.toString(),
    changedBytes: 3,
  };
  result.normalizedSourceSha256 = digest(source);
  result.normalizedInstalledSha256 = digest(normalizedInstalled);
} else {
  result.normalizedSourceSha256 = result.sourceSha256;
  result.normalizedInstalledSha256 = result.installedSha256;
}
console.log(JSON.stringify(result));
