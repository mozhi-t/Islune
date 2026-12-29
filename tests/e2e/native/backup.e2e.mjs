import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { assertDenied, completeOnboarding, invoke, invokeResult } from './helpers.mjs';
import { installFocusFixture } from './plugin-fixture.mjs';

const pluginId = 'com.islune.e2ebackup';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const executable = resolve(
  process.env.ISLUNE_E2E_BINARY ??
    join(root, 'target/debug', process.platform === 'win32' ? 'islune.exe' : 'islune'),
);
const execFileAsync = promisify(execFile);

function contained(rootPath, childPath) {
  const subpath = relative(rootPath, childPath);
  return (
    subpath !== '' && !isAbsolute(subpath) && subpath !== '..' && !subpath.startsWith(`..${sep}`)
  );
}

async function applicationPids() {
  if (process.platform === 'win32') {
    // Read only the exact E2E executable. Never kill a process or enumerate credentials.
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '$ErrorActionPreference="Stop"; @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $env:ISLUNE_E2E_PROCESS_PATH } | Select-Object -ExpandProperty ProcessId) | ConvertTo-Json -Compress',
      ],
      { windowsHide: true, env: { ...process.env, ISLUNE_E2E_PROCESS_PATH: executable } },
    );
    const value = stdout.trim() ? JSON.parse(stdout) : [];
    return Array.isArray(value) ? value : [value];
  }
  if (process.platform === 'linux') {
    const entries = await readdir('/proc');
    const matches = await Promise.all(
      entries
        .filter((id) => /^\d+$/.test(id))
        .map(async (id) => {
          try {
            return (await readlink(`/proc/${id}/exe`)) === executable ? Number(id) : null;
          } catch {
            return null;
          }
        }),
    );
    return matches.filter((pid) => pid !== null);
  }
  throw new Error('This real process-restart assertion supports Windows and Linux native drivers');
}

async function recoveryFingerprint() {
  // Raw recovery material stays in memory in the application WebView and is never sent to
  // WebDriver logs, assertions, screenshots or a plaintext fixture. Return only its digest.
  const result = await browser.execute(async () => {
    try {
      const value = await window.__TAURI_INTERNALS__.invoke('recovery_export', {
        passphrase: null,
      });
      if (!/^ISLUNE-RK1-[A-Z2-7]{5}(-[A-Z2-7]{5}){17}$/.test(value)) return { ok: false };
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
      return {
        ok: true,
        fingerprint: [...new Uint8Array(digest)]
          .map((byte) => byte.toString(16).padStart(2, '0'))
          .join(''),
      };
    } catch {
      return { ok: false };
    }
  });
  assert.equal(
    result.ok,
    true,
    'The real operating-system credential store must support recovery export',
  );
  assert.match(result.fingerprint, /^[a-f0-9]{64}$/);
  return result.fingerprint;
}

describe('real encrypted backup, restore and operating-system key persistence', () => {
  let dataDirectory;
  let databasePath;
  let fixtureDirectory;
  let original;
  let originalAttachment;
  let newAttachment;
  let later;
  let backupPath;
  let originalFingerprint;
  let passphrase;
  const originalText = `备份验收原始内容-${randomBytes(8).toString('hex')}`;
  const modifiedText = `备份后的修改-${randomBytes(8).toString('hex')}`;
  const attachmentBytes = Buffer.from(`真实附件-${randomBytes(32).toString('hex')}`, 'utf8');
  const newAttachmentBytes = Buffer.from(`恢复前的附件-${randomBytes(32).toString('hex')}`, 'utf8');

  const select = (id) =>
    invoke('database_request', {
      pluginId,
      operation: 'select',
      payload: { table: 'items', where: { id } },
    });
  const attachmentRead = (id) =>
    invoke('service_request', {
      pluginId,
      operation: 'attachments.read',
      payload: { id },
    });
  async function assertOriginalData() {
    const records = await select(original.id);
    assert.equal(records.length, 1);
    assert.equal(records[0].content, originalText);
    assert.deepEqual(records[0].attachment_ids, [originalAttachment.id]);
    assert.equal(
      (await select(later.id)).length,
      0,
      'Records created after the snapshot must not remain in the restored dataset',
    );
    const attachment = await attachmentRead(originalAttachment.id);
    assert.equal(attachment.dataUrl.split(',')[1], attachmentBytes.toString('base64'));
    assert.equal((await invoke('data_integrity')).ok, true);
  }
  async function assertModifiedData() {
    const records = await select(original.id);
    assert.equal(records[0].content, modifiedText);
    assert.deepEqual(records[0].attachment_ids, [newAttachment.id]);
    assert.equal((await select(later.id)).length, 1);
    assert.equal(
      (await attachmentRead(newAttachment.id)).dataUrl.split(',')[1],
      newAttachmentBytes.toString('base64'),
    );
  }

  before(async () => {
    await completeOnboarding();
    const info = await invoke('data_info');
    dataDirectory = await realpath(info.dataDirectory);
    databasePath = await realpath(info.databasePath);
    const runtimeRoot = await realpath(join(root, '.test-runtime'));
    assert.ok(
      contained(runtimeRoot, dataDirectory),
      'This suite may operate only inside the private test runtime directory',
    );
    assert.match(relative(runtimeRoot, dataDirectory), /^native-[^\\/]+$/);
    assert.ok(contained(dataDirectory, databasePath));
    fixtureDirectory = await mkdtemp(join(dataDirectory, 'backup-e2e-'));
    const status = await invoke('sync_status');
    assert.equal(
      status.config.bucket,
      '',
      'This local acceptance suite must never connect to a user cloud bucket',
    );
    assert.equal(status.config.enabled, false);
    assert.equal(status.config.localBackupEnabled, false);
    assert.equal(status.config.cloudBackupEnabled, false);
    assert.equal(
      info.attachmentCount,
      0,
      'The first backup suite must begin on its fresh private dataset',
    );
    const cleanup = await invoke('attachment_cleanup', { dryRun: true });
    assert.equal(cleanup.dryRun, true);
    assert.equal(cleanup.gracePeriodDays, 7);
    assert.equal(cleanup.scannedFiles, 0);
    assert.equal(cleanup.candidateFiles, 0);
    assert.equal(cleanup.deletedFiles, 0);
    assert.equal(cleanup.deletedBytes, 0);
    assert.deepEqual(cleanup.warnings, []);
    // Exercise real attachment and database APIs without requiring a separately signed catalog.
    await installFocusFixture({
      id: pluginId,
      extraTables: [
        {
          name: 'items',
          columns: [
            { name: 'content', type: 'TEXT', notNull: true, default: '' },
            { name: 'attachment_ids', type: 'JSON', notNull: true, default: [] },
          ],
        },
      ],
    });
  });
  after(() => {
    passphrase = undefined;
  });

  it('creates real SQLite data and attachments and verifies offline passphrase authentication', async () => {
    originalFingerprint = await recoveryFingerprint();
    passphrase = `Islune native recovery ${randomBytes(24).toString('base64url')}`;
    const configured = await invoke('recovery_set_passphrase', { passphrase });
    assert.equal(configured.availableLocally, true);
    assert.equal(configured.availableRemotely, false);
    await invoke('recovery_set_cloud_backup', { vaultId: configured.vaultId, enabled: false });
    assertDenied(
      await invokeResult('recovery_unlock', {
        passphrase: `wrong-${randomBytes(16).toString('hex')}`,
      }),
      'INVALID_KEY_OR_CORRUPT_DATA',
    );
    assert.equal(
      await recoveryFingerprint(),
      originalFingerprint,
      'An incorrect passphrase must not replace the stored key',
    );
    await invoke('recovery_unlock', { passphrase });
    assert.equal(await recoveryFingerprint(), originalFingerprint);
    const envelope = JSON.parse(
      await readFile(join(dataDirectory, 'sync/key-envelope.json'), 'utf8'),
    );
    assert.equal(envelope.protected, true);
    assert.equal(
      JSON.stringify(envelope).includes(passphrase),
      false,
      'The recovery envelope must not contain the passphrase',
    );
    originalAttachment = await invoke('service_request', {
      pluginId,
      operation: 'attachments.create',
      payload: {
        name: '备份原始附件.txt',
        dataUrl: `data:text/plain;base64,${attachmentBytes.toString('base64')}`,
      },
    });
    original = await invoke('database_request', {
      pluginId,
      operation: 'insert',
      payload: {
        table: 'items',
        values: { content: originalText, attachment_ids: [originalAttachment.id] },
      },
    });
    assert.ok(original.id);
    assert.match(originalAttachment.sha256, /^[a-f0-9]{64}$/);
    const live = await readFile(databasePath);
    assert.notEqual(live.subarray(0, 16).toString('ascii'), 'SQLite format 3\0');
    for (const path of [databasePath, `${databasePath}-wal`]) {
      assert.equal((await readFile(path)).includes(Buffer.from(originalText)), false);
    }
  });

  it('rejects corrupt ciphertext unchanged, restores data and missing attachment bytes, and makes a recoverable safety snapshot', async () => {
    backupPath = join(fixtureDirectory, 'original.islune-backup');
    const backup = await invoke('backup_export', { path: backupPath });
    assert.equal(resolve(backup.path), backupPath);
    const bytes = await readFile(backupPath);
    assert.equal(bytes.subarray(0, 8).toString('ascii'), 'ISLUNEB1');
    assert.equal(
      bytes.includes(Buffer.from(originalText)),
      false,
      'The local exported backup must encrypt personal content',
    );
    assert.equal(bytes.includes(attachmentBytes), false);
    newAttachment = await invoke('service_request', {
      pluginId,
      operation: 'attachments.create',
      payload: {
        name: '恢复前的附件.txt',
        dataUrl: `data:text/plain;base64,${newAttachmentBytes.toString('base64')}`,
      },
    });
    await invoke('database_request', {
      pluginId,
      operation: 'update',
      payload: {
        table: 'items',
        where: { id: original.id },
        values: { content: modifiedText, attachment_ids: [newAttachment.id] },
        expectedVersion: original.version,
      },
    });
    later = await invoke('database_request', {
      pluginId,
      operation: 'insert',
      payload: { table: 'items', values: { content: '快照后创建的记录' } },
    });
    // Resolve the file while it still exists. Deleting the last reference removes the bytes.
    const attachmentPath = await realpath(
      join(
        dataDirectory,
        'attachments',
        originalAttachment.sha256.slice(0, 2),
        originalAttachment.sha256,
      ),
    );
    assert.ok(contained(dataDirectory, attachmentPath));
    await invoke('service_request', {
      pluginId,
      operation: 'attachments.delete',
      payload: { id: originalAttachment.id },
    });
    await assert.rejects(stat(attachmentPath), { code: 'ENOENT' });
    const corruptPath = join(fixtureDirectory, 'corrupt.islune-backup');
    bytes[bytes.length - 1] ^= 0x80;
    await writeFile(corruptPath, bytes);
    const backupsBefore = (await invoke('backup_list', { remote: false }))
      .map((record) => record.id)
      .sort();
    assertDenied(
      await invokeResult('backup_restore', { path: corruptPath }),
      'INVALID_KEY_OR_CORRUPT_DATA',
    );
    await assertModifiedData();
    assert.deepEqual(
      (await invoke('backup_list', { remote: false })).map((record) => record.id).sort(),
      backupsBefore,
    );
    await assert.rejects(
      stat(attachmentPath),
      { code: 'ENOENT' },
      'A rejected archive must not partially write attachment files',
    );
    const safety = await invoke('backup_restore', { path: backupPath });
    assert.notEqual(safety.id, backup.id);
    const safetyPath = await realpath(safety.path);
    assert.ok(contained(dataDirectory, safetyPath));
    assert.ok((await stat(safetyPath)).size > 8);
    assert.ok(
      (await invoke('backup_list', { remote: false })).some((record) => record.id === safety.id),
    );
    const databaseFolder = dirname(databasePath);
    const snapshots = (await readdir(databaseFolder)).filter((name) =>
      /^pre-restore-.*\.db$/.test(name),
    );
    assert.ok(snapshots.length > 0, 'Restore must retain an immediate safety snapshot');
    for (const name of snapshots) {
      const snapshot = await readFile(join(databaseFolder, name));
      assert.notEqual(snapshot.subarray(0, 16).toString('ascii'), 'SQLite format 3\0');
      assert.equal(snapshot.includes(Buffer.from(modifiedText)), false);
    }
    assert.equal((await invoke('attachment_cleanup', { dryRun: true })).dryRun, true);
    await assertOriginalData();
    assert.equal(
      (await readFile(attachmentPath)).toString('base64'),
      attachmentBytes.toString('base64'),
    );
    // Prove that the pre-restore snapshot actually recovers the later state, then leave the
    // application on the original dataset so the process-restart check has a known baseline.
    await invoke('backup_restore', { path: safetyPath });
    await assertModifiedData();
    await invoke('backup_restore', { path: backupPath });
    await assertOriginalData();
  });

  it('restarts the actual application process and reads the same OS-keyring key and SQLite dataset', async () => {
    const oldPids = await applicationPids();
    assert.equal(
      oldPids.length,
      1,
      'The isolated E2E session must own exactly one application process',
    );
    await browser.reloadSession();
    await completeOnboarding();
    let restartedPids = [];
    await browser.waitUntil(
      async () => {
        restartedPids = await applicationPids();
        return restartedPids.length === 1 && !restartedPids.includes(oldPids[0]);
      },
      {
        timeout: 15000,
        interval: 500,
        timeoutMsg:
          'reloadSession must terminate the old application process, not merely reload a WebView',
      },
    );
    const info = await invoke('data_info');
    assert.equal(await realpath(info.databasePath), databasePath);
    assert.equal(
      await recoveryFingerprint(),
      originalFingerprint,
      'A fresh native process must retrieve the identical key from the operating-system credential store',
    );
    const evidenceDirectory = join(root, 'test-results/native');
    await mkdir(evidenceDirectory, { recursive: true });
    await writeFile(
      join(evidenceDirectory, 'restart-evidence.json'),
      JSON.stringify(
        {
          checkedAt: new Date().toISOString(),
          oldPid: oldPids[0],
          newPid: restartedPids[0],
          databasePath,
          sameRecoveryKey: true,
        },
        null,
        2,
      ),
    );
    console.info(
      `Verified native application process restart: ${oldPids[0]} -> ${restartedPids[0]}`,
    );
    await assertOriginalData();
    await invoke('recovery_unlock', { passphrase });
    assert.equal(await recoveryFingerprint(), originalFingerprint);
    const status = await invoke('sync_status');
    assert.equal(status.config.bucket, '');
    assert.equal(status.config.cloudKeyBackupEnabled, false);
    assert.deepEqual(status.keyProtection, { passphraseSet: true, backedUp: false });
  });
});
