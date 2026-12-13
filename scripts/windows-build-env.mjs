import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const local = fileURLToPath(new URL('../.tools/windows-build/', import.meta.url));

function run(program, args, env) {
  return spawnSync(program, args, { env, encoding: 'utf8', windowsHide: true });
}

function upperCaseKeys(env) {
  return Object.fromEntries(Object.entries(env).map(([key, value]) => [key.toUpperCase(), value]));
}

function loadMsvc(env, arch) {
  const current = env.VSCMD_ARG_TGT_ARCH === 'x64' ? 'amd64' : env.VSCMD_ARG_TGT_ARCH;
  if (env.VSCMD_VER && env.INCLUDE && env.LIB && current === arch) return env;

  const vswhere = join(
    env['PROGRAMFILES(X86)'] || env.PROGRAMFILES,
    'Microsoft Visual Studio',
    'Installer',
    'vswhere.exe',
  );
  const installation = run(
    vswhere,
    [
      '-latest',
      '-products',
      '*',
      '-requires',
      'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      '-property',
      'installationPath',
      '-utf8',
    ],
    env,
  ).stdout?.trim();
  if (!installation)
    throw new Error(
      '未找到 MSVC。请在 Visual Studio Installer 中安装 C++ 桌面开发工具和 Windows SDK。',
    );

  const powershell = join(
    env.SYSTEMROOT,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  const script = `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $launch = Join-Path $env:ISLUNE_VS_INSTALLATION 'Common7/Tools/Launch-VsDevShell.ps1'
    & $launch -Arch $env:ISLUNE_VS_ARCH -HostArch $env:ISLUNE_VS_HOST_ARCH -SkipAutomaticLocation | Out-Null
    Remove-Item Env:ISLUNE_VS_INSTALLATION
    Remove-Item Env:ISLUNE_VS_ARCH,Env:ISLUNE_VS_HOST_ARCH
    if (!$env:VSCMD_VER -or !$env:INCLUDE -or !$env:LIB) { throw 'Incomplete MSVC environment' }
    $variables = @{}
    foreach ($entry in Get-ChildItem Env:) { $variables[$entry.Name] = $entry.Value }
    ConvertTo-Json -InputObject $variables -Compress
  `;
  const result = run(
    powershell,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    {
      ...env,
      ISLUNE_VS_INSTALLATION: installation,
      ISLUNE_VS_ARCH: arch,
      ISLUNE_VS_HOST_ARCH: process.arch === 'arm64' ? 'arm64' : 'amd64',
    },
  );
  if (result.status === 0) {
    try {
      return upperCaseKeys(JSON.parse(result.stdout));
    } catch {
      throw new Error('无法读取 Visual Studio 的构建环境。');
    }
  }
  throw new Error('无法加载 MSVC 构建环境。请检查 Visual Studio 的 C++ 和 Windows SDK 组件。');
}

function findTool(name, args, matches, directories, env) {
  for (const directory of directories) {
    const executable = join(directory, name);
    if (!existsSync(executable)) continue;
    const result = run(executable, args, env);
    if (result.status === 0 && matches.test(result.stdout)) return executable;
  }
}

export function windowsBuildEnv(env, target) {
  if (process.platform !== 'win32') return env;

  const arch =
    { aarch64: 'arm64', i686: 'x86', x86_64: 'amd64' }[target?.split('-')[0]] ??
    (process.arch === 'arm64' ? 'arm64' : 'amd64');
  env = loadMsvc(upperCaseKeys(env), arch);
  const temp = join(local, 'temp');
  mkdirSync(temp, { recursive: true });
  const portable = [
    join(local, 'nasm'),
    join(local, 'perl', 'perl', 'bin'),
    join(local, 'perl', 'bin'),
    join(local, 'perl', 'c', 'bin'),
  ].filter(existsSync);
  const directories = [...env.PATH.split(delimiter).filter(Boolean), ...portable];
  env = { ...env, TEMP: temp, TMP: temp, PATH: directories.join(delimiter) };

  const nasm = findTool('nasm.exe', ['-v'], /NASM version/i, directories, env);
  if (!nasm) {
    throw new Error(
      '找不到可运行的 NASM。请将 nasm.exe 加入 PATH，或放入 .tools/windows-build/nasm/。',
    );
  }

  const perlArgs = ['-e', 'print $^O'];
  const configuredPerl = env.OPENSSL_SRC_PERL || env.PERL;
  const perl = configuredPerl || findTool('perl.exe', perlArgs, /^MSWin32$/, directories, env);
  const probe = configuredPerl && run(configuredPerl, perlArgs, env);
  if (!perl || (probe && (probe.status !== 0 || probe.stdout !== 'MSWin32'))) {
    throw new Error(
      '找不到可运行的 Windows 原生 Perl。请安装 Strawberry Perl，或解压便携版到 .tools/windows-build/perl/。',
    );
  }
  const toolPaths = isAbsolute(perl) ? [dirname(nasm), dirname(perl)] : [dirname(nasm)];
  // Use the SDK selected by MSVC instead of having the resource compiler rediscover it.
  const sdkHost = { arm64: 'arm64', ia32: 'x86', x64: 'x64' }[process.arch];
  const sdkRc =
    env.WINDOWSSDKVERBINPATH && sdkHost && join(env.WINDOWSSDKVERBINPATH, sdkHost, 'rc.exe');
  return {
    ...env,
    OPENSSL_SRC_PERL: perl,
    ...(!env.RC && sdkRc && existsSync(sdkRc) ? { RC: sdkRc } : {}),
    PATH: [...new Set([...toolPaths, ...directories])].join(delimiter),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  windowsBuildEnv(process.env);
  console.log('MSVC、NASM、Windows 原生 Perl 和项目临时目录已就绪。');
}
