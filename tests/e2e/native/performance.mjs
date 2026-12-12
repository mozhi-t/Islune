import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const observed = new Set();
const execFileAsync = promisify(execFile);

export async function recordNativeBaseline() {
  if (process.platform !== 'win32') return;
  const readyAt = new Date().toISOString();
  const executable = resolve(
    process.env.ISLUNE_E2E_BINARY ?? join(root, 'target/debug/islune.exe'),
  );
  const script = `
$ErrorActionPreference='Stop'
$taskProcesses=@(Get-CimInstance Win32_Process)
$taskApps=@($taskProcesses | Where-Object { $_.ExecutablePath -eq $env:ISLUNE_E2E_PROCESS_PATH })
if ($taskApps.Count -ne 1) { throw 'Expected one isolated application process' }
$taskApp=$taskApps[0]
$taskIds=[System.Collections.Generic.HashSet[int]]::new()
[void]$taskIds.Add([int]$taskApp.ProcessId)
do {
  $taskAdded=$false
  foreach ($taskProcess in $taskProcesses) {
    if ($taskIds.Contains([int]$taskProcess.ParentProcessId) -and !$taskIds.Contains([int]$taskProcess.ProcessId)) {
      [void]$taskIds.Add([int]$taskProcess.ProcessId)
      $taskAdded=$true
    }
  }
} while ($taskAdded)
$taskMemory=@(foreach ($taskProcess in $taskProcesses) {
  if ($taskIds.Contains([int]$taskProcess.ProcessId) -and $taskProcess.Name -in @('islune.exe','msedgewebview2.exe')) {
    $taskNative=Get-Process -Id $taskProcess.ProcessId -ErrorAction SilentlyContinue
    if ($taskNative) { [pscustomobject]@{pid=$taskProcess.ProcessId;name=$taskProcess.Name;workingSetBytes=$taskNative.WorkingSet64;privateBytes=$taskNative.PrivateMemorySize64} }
  }
})
[pscustomobject]@{pid=$taskApp.ProcessId;createdAt=$taskApp.CreationDate.ToUniversalTime().ToString('o');processes=$taskMemory} | ConvertTo-Json -Depth 4 -Compress
`;
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        windowsHide: true,
        env: { ...process.env, ISLUNE_E2E_PROCESS_PATH: executable },
      },
    );
    const result = JSON.parse(stdout.trim());
    if (observed.has(result.pid)) return;
    observed.add(result.pid);
    const directory = join(root, 'test-results/native');
    const path = join(directory, 'performance-baseline.json');
    await mkdir(directory, { recursive: true });
    const previous = await readFile(path, 'utf8')
      .then(JSON.parse)
      .catch(() => []);
    const sample = {
      ...result,
      testDataDirectory: process.env.ISLUNE_DATA_DIR,
      readyAt,
      processCreationToMainReadyMs: Date.parse(readyAt) - Date.parse(result.createdAt),
      summedWorkingSetBytes: result.processes.reduce(
        (sum, process) => sum + process.workingSetBytes,
        0,
      ),
      summedPrivateBytes: result.processes.reduce((sum, process) => sum + process.privateBytes, 0),
      scope:
        'Debug build under WebDriver; native process creation to first observed React h1 plus successful normal IPC. Includes scheduling and observation overhead; OS caches are not controlled. Working-set sum includes shared pages and is not unique physical usage. Driver processes excluded.',
    };
    await writeFile(path, JSON.stringify([...previous, sample], null, 2));
    console.info(
      `Native baseline PID ${sample.pid}: observed launch to main ready ${sample.processCreationToMainReadyMs} ms; application + WebView working-set sum ${Math.round(sample.summedWorkingSetBytes / 1048576)} MiB`,
    );
  } catch (error) {
    console.warn(`Native performance baseline unavailable: ${error.message}`);
  }
}
