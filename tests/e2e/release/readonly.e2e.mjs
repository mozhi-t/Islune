import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Deliberately independent of native/helpers.mjs: those debug tests complete
// onboarding and write business data. This Release smoke invokes only these two
// ordinary read operations, and never clicks an onboarding or settings control.
async function readCommand(command) {
  assert.ok(['data_info', 'data_integrity'].includes(command));
  const result = await browser.execute(async (command) => {
    try {
      return { ok: true, value: await window.__TAURI_INTERNALS__.invoke(command) };
    } catch (error) {
      return {
        ok: false,
        failure: { code: error?.code, message: error?.message ?? String(error) },
      };
    }
  }, command);
  assert.equal(result.ok, true, `${command}: ${JSON.stringify(result.failure)}`);
  return result.value;
}

describe('Installed Release read-only first launch', () => {
  it('opens the real application and validates its default database without completing onboarding', async () => {
    await browser.setTimeout({ script: 60000 });
    await browser.waitUntil(
      async () => browser.execute(() => Boolean(window.__TAURI_INTERNALS__?.invoke)),
      { timeout: 30000 },
    );
    await $('h1').waitForDisplayed({ timeout: 30000 });
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const config = JSON.parse(
      await readFile(join(root, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'),
    );
    const info = await readCommand('data_info');
    assert.equal(
      resolve(info.dataDirectory).toLowerCase(),
      resolve(process.env.APPDATA, config.identifier).toLowerCase(),
    );
    assert.equal(
      resolve(info.databasePath).toLowerCase(),
      resolve(info.dataDirectory, 'data/workspace.db').toLowerCase(),
    );
    assert.equal(info.attachmentCount, 0);
    assert.equal(info.pluginCount, 5);
    const integrity = await readCommand('data_integrity');
    assert.equal(integrity.ok, true);
    assert.deepEqual(integrity.messages, ['ok']);
    assert.equal(integrity.foreignKeyViolations, 0);
    const text = await $('body').getText();
    assert.match(text, /Islune/);
    assert.match(text, /欢迎来到/);
    assert.doesNotMatch(text, /创建工作空间|切换工作空间|工作空间列表/);
    const directory = process.env.ISLUNE_RELEASE_REPORT_DIR;
    await browser.saveScreenshot(join(directory, 'release-first-launch.png'));
    await writeFile(
      join(directory, 'readonly-report.json'),
      JSON.stringify(
        {
          checkedAt: new Date().toISOString(),
          executable: process.env.ISLUNE_RELEASE_EXE,
          databasePath: info.databasePath,
          dataDirectory: info.dataDirectory,
          pluginCount: info.pluginCount,
          attachmentCount: info.attachmentCount,
          integrity,
          onboardingCompletedByTest: false,
          explicitCommands: ['data_info', 'data_integrity'],
          scope:
            'Real Release first initialization may create default SQLite/config/ui.session. The automation reads IPC/DOM only.',
        },
        null,
        2,
      ),
    );
  });
});
