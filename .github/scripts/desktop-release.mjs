import { spawnSync, execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

const [command, ...args] = process.argv.slice(2);
const stableVersionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const versionPattern = /^((0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*))(?:-beta\.([1-9]\d*))?$/;
const releaseManifestPattern = /^releases\/v([^/]+)\/manifest\.json$/;
const releaseAutomation = new Set([
  '.github/scripts/desktop-release.mjs',
  '.github/workflows/desktop-release.yml',
]);
const windowsTypes = { exe: 'EXE', msi: 'MSI' };
const linuxTypes = { appimage: 'AppImage', deb: 'DEB', rpm: 'RPM' };
const macTypes = { dmg: 'DMG' };
const platforms = {
  'windows-x64': {
    label: 'Windows · x64 (64 位)',
    labelEn: 'Windows · x64 (64-bit)',
    rustTarget: 'x86_64-pc-windows-msvc',
    runner: 'windows-2022',
    types: windowsTypes,
  },
  'windows-arm64': {
    label: 'Windows · ARM64',
    labelEn: 'Windows · ARM64',
    rustTarget: 'aarch64-pc-windows-msvc',
    runner: 'windows-2022',
    types: windowsTypes,
  },
  'windows-x86': {
    label: 'Windows · x86 (32 位)',
    labelEn: 'Windows · x86 (32-bit)',
    rustTarget: 'i686-pc-windows-msvc',
    runner: 'windows-2022',
    types: windowsTypes,
  },
  'linux-x64': {
    label: 'Linux · x64 (64 位)',
    labelEn: 'Linux · x64 (64-bit)',
    rustTarget: 'x86_64-unknown-linux-gnu',
    runner: 'ubuntu-22.04',
    types: linuxTypes,
  },
  'linux-arm64': {
    label: 'Linux · ARM64',
    labelEn: 'Linux · ARM64',
    rustTarget: 'aarch64-unknown-linux-gnu',
    runner: 'ubuntu-22.04-arm',
    types: linuxTypes,
  },
  'macos-arm64': {
    label: 'macOS · Apple 芯片 (ARM64)',
    labelEn: 'macOS · Apple silicon (ARM64)',
    rustTarget: 'aarch64-apple-darwin',
    runner: 'macos-15',
    types: macTypes,
  },
  'macos-x64': {
    label: 'macOS · Intel (x64)',
    labelEn: 'macOS · Intel (x64)',
    rustTarget: 'x86_64-apple-darwin',
    runner: 'macos-15-intel',
    types: macTypes,
  },
};
const androidPlatforms = {
  'android-arm64': {
    label: 'Android · ARM64',
    labelEn: 'Android · ARM64',
    abi: 'arm64-v8a',
    types: { apk: 'APK' },
  },
  'android-x64': {
    label: 'Android · x86_64',
    labelEn: 'Android · x86_64',
    abi: 'x86_64',
    types: { apk: 'APK' },
  },
};

// The existing desktop matrix stays independent of Android keystores and SDKs.
function releaseTargets(option) {
  requireCondition(
    option === undefined || option === '--android',
    'Expected --android or no additional release target.',
  );
  return option ? { ...platforms, ...androidPlatforms } : platforms;
}

function verifyAndroidPackage(path, tag, target) {
  const expected = process.env.ISLUNE_ANDROID_CERT_SHA256?.replaceAll(':', '').toLowerCase();
  requireCondition(
    expected && /^[a-f0-9]{64}$/.test(expected),
    'Set ISLUNE_ANDROID_CERT_SHA256 to the Android release signing certificate fingerprint.',
  );
  requireCondition(process.env.ANDROID_HOME, 'Set ANDROID_HOME to check Android release packages.');
  const tools = join(process.env.ANDROID_HOME, 'build-tools', '36.0.0');
  const env = { ...process.env };
  delete env.ISLUNE_RELEASE_SIGNING_KEY;
  const run = (file, args) =>
    execFileSync(file, args, { encoding: 'utf8', env, windowsHide: true });
  const badging = run(join(tools, 'aapt'), ['dump', 'badging', path]);
  const pkg = /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/m.exec(badging);
  requireCondition(
    pkg &&
      pkg[1] === 'io.github.mozhit.islune.mobile' &&
      Number(pkg[2]) > 0 &&
      pkg[3] === releaseTag(tag).version &&
      /^native-code: (.+)$/m.exec(badging)?.[1].trim() ===
        "'" + androidPlatforms[target].abi + "'" &&
      !/^application-debuggable/m.test(badging),
    'Unexpected Android package ID, version, architecture or debug build for ' + target + '.',
  );
  const signed = run('java', [
    '-jar',
    join(tools, 'lib', 'apksigner.jar'),
    'verify',
    '--print-certs',
    path,
  ]);
  const certificates = Array.from(
    signed.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})\s*$/gim),
  );
  requireCondition(
    certificates.length === 1 &&
      certificates[0][1].toLowerCase() === expected &&
      !/^Signer #\d+ certificate DN: .*CN=Android Debug(?:,|$)/im.test(signed),
    'Android release certificate does not match the configured signing identity.',
  );
  run(join(tools, 'zipalign'), ['-c', '-P', '16', '4', path]);
}

const changeKeys = ['added', 'fixed', 'other'];
const releaseLocales = {
  'zh-CN': {
    heading: '简体中文',
    beta: '这是 Beta 测试版，尚未经过系统性验证，使用中可能出现不稳定情况。',
    titles: ['新增', '修复', '其他'],
    empty: '暂无',
    downloads: '下载安装包',
    tableHeader: '| 平台 | 下载 |',
    installer: '安装器',
    alternative: '备用安装包',
  },
  en: {
    heading: 'English',
    beta: 'This beta has not been fully tested and may be unstable.',
    titles: ['Added', 'Fixed', 'Other'],
    empty: 'None',
    downloads: 'Downloads',
    tableHeader: '| Platform | Download |',
    installer: 'Installer',
    alternative: 'Alternative package',
  },
};
const json = async (path) => JSON.parse(await readFile(path, 'utf8'));
const writeJson = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function releaseVersion(version) {
  const match = typeof version === 'string' && versionPattern.exec(version);
  requireCondition(match, 'The release version must use X.Y.Z or X.Y.Z-beta.N.');
  const [, core, major, minor, patch, beta] = match;
  requireCondition(
    Number(major) <= 255 && Number(minor) <= 255 && Number(patch) <= 65535,
    'The version exceeds MSI version limits.',
  );
  return { core, beta };
}

function releaseTag(tag) {
  requireCondition(tag.startsWith('v'), 'The release tag must start with v.');
  const version = tag.slice(1);
  return { ...releaseVersion(version), version };
}

function validReleaseDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) {
    return false;
  }
  const utc = new Date(date + 'T00:00:00Z');
  return Number.isFinite(utc.getTime()) && utc.toISOString().slice(0, 10) === date;
}

async function validateManifest(tag, read = async (path) => readFile(path, 'utf8')) {
  const { beta } = releaseTag(tag);
  const path = `releases/${tag}/manifest.json`;
  const manifest = JSON.parse(await read(path));
  requireCondition(
    manifest.schemaVersion === 2 &&
      manifest.version === tag &&
      validReleaseDate(manifest.releaseDate) &&
      manifest.beta === Boolean(beta) &&
      Array.isArray(manifest.installers) &&
      manifest.installers.length === 0,
    `${path} must have a matching version and beta flag, schemaVersion 2, a YYYY-MM-DD releaseDate, and an empty installers array.`,
  );
  const locales = Object.keys(releaseLocales);
  requireCondition(
    manifest.changes && Object.keys(manifest.changes).length === locales.length,
    `${path} must contain zh-CN and en release notes.`,
  );
  for (const locale of locales) {
    const changes = manifest.changes[locale];
    requireCondition(
      changes &&
        Object.keys(changes).length === changeKeys.length &&
        changeKeys.every(
          (key) =>
            Array.isArray(changes[key]) &&
            changes[key].every(
              (entry) =>
                typeof entry === 'string' &&
                entry === entry.trim() &&
                entry.length > 0 &&
                !/[\r\n\p{Cc}]/u.test(entry),
            ),
        ) &&
        changeKeys.some((key) => changes[key].length > 0),
      `${path} must contain added, fixed and other arrays for ${locale} with at least one single-line change.`,
    );
  }
  return manifest;
}

async function validateRelease(pr, head, base, merged = head) {
  requireCondition(
    pr.base.ref === 'main' && pr.head.repo?.full_name === process.env.GITHUB_REPOSITORY,
    'Release PRs must target main from a branch in this repository.',
  );
  const match = /^repo\(releases\): ?(v\S+)$/.exec(pr.title);
  requireCondition(match, 'Use repo(releases): vX.Y.Z or repo(releases): vX.Y.Z-beta.N.');
  const tag = match[1];
  const { core, beta, version } = releaseTag(tag);
  requireCondition(sha.test(head) && sha.test(base) && sha.test(merged), 'Commit SHA is invalid.');
  const tagged = git('rev-parse', '--verify', `refs/tags/${tag}^{commit}`);
  const manifestPath = `releases/${tag}/manifest.json`;
  const previous = new Set(git('ls-tree', '-r', '--name-only', base, 'releases').split('\n'));
  const repair = previous.has(manifestPath);
  if (repair) {
    requireCondition(
      pr.head.ref === `release/repair-${tag}` &&
        git('merge-base', tagged, base) === tagged &&
        git('log', '-1', '--format=%H', tagged, '--', manifestPath) === tagged,
      'Release repair PRs require the original version commit on main and a release/repair-vX.Y.Z branch.',
    );
    for (const source of [base, tagged]) {
      const changed = git('diff', '--no-renames', '--name-only', source, merged).split('\n');
      requireCondition(
        changed.every((path) => releaseAutomation.has(path)),
        'Release repair PRs may only change desktop release automation. The tagged software and notes must stay identical.',
      );
    }
  } else {
    requireCondition(tagged === head, `Push the ${tag} tag pointing to the PR head commit.`);
    requireCondition(
      !beta || !previous.has(`releases/v${core}/manifest.json`),
      `v${core} is already finalized. Choose the next target version for this beta.`,
    );
    const releaseFiles = git('diff', '--name-only', base, merged, '--', 'releases')
      .split('\n')
      .filter((path) => versionPattern.test(releaseManifestPattern.exec(path)?.[1] ?? ''));
    requireCondition(
      releaseFiles.length === 1 && releaseFiles[0] === manifestPath,
      'Add one versioned manifest and preserve the manifests for previous releases.',
    );
  }
  const manifest = await validateManifest(tag, (path) => git('show', `${merged}:${path}`));
  return { tag, version, beta: manifest.beta };
}

async function github(path) {
  const response = await fetch(
    `${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}/${path}`,
    {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${process.env.GH_TOKEN}`,
      },
    },
  );
  requireCondition(response.ok, `GitHub API returned HTTP ${response.status}.`);
  return response.json();
}

async function plan() {
  const event = await json(process.env.GITHUB_EVENT_PATH);
  if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
    const pr = event.pull_request;
    const ancestor = git('merge-base', pr.base.sha, pr.head.sha);
    await validateRelease(pr, pr.head.sha, ancestor);
    return;
  }
  const after = process.env.GITHUB_SHA;
  requireCondition(
    event.ref === 'refs/heads/main' && event.after === after && sha.test(event.before),
    'Expected a push to main.',
  );
  let pr;
  for (let attempt = 0; attempt < 5; attempt++) {
    const pulls = await github(`commits/${after}/pulls?per_page=100`);
    pr = pulls.find(
      (pull) => pull.base.ref === 'main' && pull.merge_commit_sha === after && pull.merged_at,
    );
    if (pr) break;
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  requireCondition(
    pr && sha.test(pr.head.sha),
    'The main commit must come from a merged release PR.',
  );
  const release = await validateRelease(pr, pr.head.sha, event.before, after);
  requireCondition(
    git('rev-parse', `${pr.head.sha}^{tree}`) === git('rev-parse', `${after}^{tree}`),
    'The merged source must match the release PR head. Update the release branch against main before merging.',
  );
  const matrix = JSON.stringify({
    include: Object.entries(platforms).map(([target, { rustTarget, runner, types }]) => ({
      target,
      rustTarget,
      runner,
      bundles: Object.keys(types)
        .map((kind) => (kind === 'exe' ? 'nsis' : kind))
        .join(','),
    })),
  });
  await writeFile(
    process.env.GITHUB_OUTPUT,
    Object.entries({ ...release, matrix })
      .map(([key, value]) => `${key}=${value}\n`)
      .join(''),
  );
}

async function hash(path) {
  const sha256 = createHash('sha256');
  for await (const chunk of createReadStream(path)) sha256.update(chunk);
  return sha256.digest();
}

async function prepareBuild(version) {
  const { core } = releaseVersion(version);
  const path = 'apps/desktop/src-tauri/tauri.conf.json';
  const config = await json(path);
  config.version = version;
  if (process.platform === 'win32') {
    // Windows Installer requires a numeric ProductVersion. The app retains full SemVer.
    const windows = (config.bundle.windows ??= {});
    windows.wix = { ...windows.wix, version: core };
  }
  if (process.platform === 'darwin') {
    const macos = { infoPlist: './release-version.plist', bundleVersion: core };
    const plist = `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${core}</string></dict></plist>\n`;
    config.bundle.macOS = { ...config.bundle.macOS, ...macos };
    await writeFile('apps/desktop/src-tauri/release-version.plist', plist);
    const setupPath = 'apps/desktop/setup/src-tauri/tauri.conf.json';
    const setup = await json(setupPath);
    setup.bundle.macOS = { ...setup.bundle.macOS, ...macos };
    await writeFile('apps/desktop/setup/src-tauri/release-version.plist', plist);
    await writeJson(setupPath, setup);
  }
  await writeJson(path, config);
}

function rpmConfig(version) {
  const { core, beta } = releaseVersion(version);
  requireCondition(beta, 'The RPM version override is for beta packages.');
  // RPM compares Release when the numeric package Version is the same.
  console.log(
    JSON.stringify({ version: core, bundle: { linux: { rpm: { release: `0.beta.${beta}` } } } }),
  );
}

async function validatePlugins(directory, tag) {
  const contents = await readFile(join(directory, 'manifest.json'));
  const sig = await readFile(join(directory, 'manifest.json.sig'), 'utf8');
  const source = await json('apps/desktop/src-tauri/plugin-distribution.json');
  const raw = Buffer.from(source.publicKey, 'base64');
  requireCondition(raw.length === 32, 'Invalid distribution trust root.');
  const publicKey = createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]),
    format: 'der',
    type: 'spki',
  });
  requireCondition(
    verify(null, contents, publicKey, Buffer.from(sig.trim(), 'base64')),
    'Plugin manifest signature is invalid.',
  );
  const manifest = JSON.parse(contents);
  const schema = await json(
    new URL('../../packages/plugin-protocol/schemas/manifest.schema.json', import.meta.url),
  );
  const catalogName = source.catalog;
  requireCondition(
    Array.isArray(manifest.plugins) && manifest.plugins.length > 0,
    'Missing plugin release entries.',
  );
  const expectedIds = manifest.plugins.map((entry) => entry.id);
  requireCondition(
    new Set(expectedIds).size === expectedIds.length &&
      expectedIds.every(
        (id) =>
          typeof id === 'string' &&
          id.startsWith(source.prefix) &&
          /^[a-z][a-z0-9-]*$/.test(id.slice(source.prefix.length)),
      ),
    'Invalid or duplicate publisher entry.',
  );
  const catalog = manifest.schemaVersion === 2 ? await json(join(directory, catalogName)) : null;
  requireCondition(
    (manifest.schemaVersion === 1 && manifest.releaseTag === tag) ||
      (manifest.schemaVersion === 2 &&
        manifest.version === tag &&
        manifest.beta === false &&
        tag === 'plugins-' + manifest.releaseDate &&
        validReleaseDate(manifest.releaseDate) &&
        catalog?.schemaVersion === 1 &&
        catalog.releaseTag === tag &&
        (await hash(join(directory, catalogName))).toString('hex') ===
          manifest.officialCatalogSha256 &&
        Array.isArray(catalog.plugins) &&
        catalog.plugins.length === expectedIds.length &&
        new Set(catalog.plugins.map((plugin) => plugin.id)).size === expectedIds.length),
    'Plugin release tag does not match its manifest.',
  );
  for (const id of expectedIds) {
    const item = manifest.plugins.find((plugin) => plugin.id === id);
    requireCondition(
      item &&
        stableVersionPattern.test(item.version) &&
        item.asset === `${id}-${item.version}.islune-plugin`,
      `Plugin manifest is missing ${id}.`,
    );
    if (catalog) {
      const fields = [
        'id',
        'name',
        'nameEn',
        'version',
        'description',
        'minimumHostVersion',
        'systemVersion',
      ];
      const entry = catalog.plugins.find((plugin) => plugin.id === id);
      requireCondition(
        entry &&
          stableVersionPattern.test(entry.minimumHostVersion) &&
          JSON.stringify(item.platforms) === JSON.stringify(entry.platforms) &&
          fields.every((field) => item[field] === entry[field]),
        `Plugin metadata differs from the catalog for ${id}.`,
      );
    }
    const targets = item.platforms;
    requireCondition(
      targets === undefined ||
        (Array.isArray(targets) &&
          targets.length > 0 &&
          targets.length <= schema.properties.platforms.maxItems &&
          new Set(targets).size === targets.length &&
          targets.every((target) => schema.properties.platforms.items.enum.includes(target))),
      'Invalid plugin platforms for ' + id + '.',
    );
    requireCondition(
      schema.properties.systemVersion.enum.includes(item.systemVersion),
      'Unsupported plugin system version for ' + id + '.',
    );
    const path = join(directory, item.asset);
    requireCondition(
      (await stat(path)).size === item.size && (await hash(path)).toString('hex') === item.sha256,
      `Plugin asset ${item.asset} failed verification.`,
    );
  }
}

function assetsFor(target, tag) {
  const spec = Object.hasOwn(platforms, target) ? platforms[target] : androidPlatforms[target];
  requireCondition(spec?.types, 'Unsupported installer target ' + target + '.');
  return Object.entries(spec.types).map(([kind, label], index) => {
    const extension = kind === 'appimage' ? 'AppImage' : kind;
    const recommended = index === 0;
    const name = `Islune-${tag}-${target}${recommended ? '-setup' : ''}.${extension}`;
    return { kind, label, extension, name, recommended };
  });
}

async function collect(tag, target, destination, apk) {
  const version = releaseTag(tag);
  if (Object.hasOwn(androidPlatforms, target)) {
    requireCondition(apk?.endsWith('.apk'), 'Supply a signed Android release APK.');
    verifyAndroidPackage(apk, tag, target);
    await mkdir(destination, { recursive: true });
    await copyFile(apk, join(destination, assetsFor(target, tag)[0].name));
    return;
  }
  const files = await readdir('dist');
  await mkdir(destination, { recursive: true });
  for (const { extension, name } of assetsFor(target, tag)) {
    const matching = files.filter((file) => file.endsWith('.' + extension));
    requireCondition(
      matching.length === 1,
      `Expected one .${extension} installer, got ${matching.length}.`,
    );
    const source = join('dist', matching[0]);
    const output = join(destination, name);
    if (extension === 'deb' && version.beta) {
      requireCondition(
        process.platform === 'linux',
        'Beta Debian packages must be prepared on Linux.',
      );
      // Debian uses a tilde to sort a pre-release before the matching final package.
      const directory = await mkdtemp(join(tmpdir(), 'islune-deb-beta-'));
      try {
        execFileSync('dpkg-deb', ['--raw-extract', source, directory], { stdio: 'inherit' });
        const controlPath = join(directory, 'DEBIAN/control');
        const control = await readFile(controlPath, 'utf8');
        const previous = `Version: ${version.core}-beta.${version.beta}\n`;
        requireCondition(
          control.includes('\n' + previous),
          'Missing the beta version in the Debian control file.',
        );
        await writeFile(
          controlPath,
          control.replace('\n' + previous, `\nVersion: ${version.core}~beta.${version.beta}\n`),
        );
        execFileSync('dpkg-deb', ['--build', '--root-owner-group', directory, output], {
          stdio: 'inherit',
        });
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    } else {
      await copyFile(source, output);
    }
  }
}

function markdownText(text) {
  return text
    .replace(/[&<>]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character])
    .replace(/[\\`*_{}\[\]()#!|]/g, '\\$&');
}

function releaseNotes({ beta, releaseDate, changes }, installers, targets) {
  const sections = Object.entries(releaseLocales).map(([locale, copy]) => {
    const downloadRows = Object.entries(targets).map(([target, platform]) => {
      const links = installers
        .filter((item) => `${item.platform}-${item.arch}` === target)
        .map(({ recommended, label, url }) => {
          const name = recommended ? copy.installer : copy.alternative;
          const caption = locale === 'en' ? `${name} (${label})` : `${name}（${label}）`;
          return `[${caption}](${url})`;
        });
      const label = locale === 'en' ? platform.labelEn : platform.label;
      return `| ${label} | ${links.join(' · ')} |`;
    });
    return [
      `## ${copy.heading}`,
      beta ? `> [!WARNING]\n> ${copy.beta}` : '',
      ...changeKeys.map((key, index) => {
        const entries = changes[locale][key];
        const items = (entries.length ? entries : [copy.empty]).map(
          (entry) => '- ' + markdownText(entry),
        );
        return `### ${copy.titles[index]}\n\n${items.join('\n')}`;
      }),
      `### ${copy.downloads}\n\n${[copy.tableHeader, '| --- | --- |', ...downloadRows].join('\n')}`,
    ]
      .filter(Boolean)
      .join('\n\n');
  });
  return [`发布日期 / Release date · ${releaseDate}`, ...sections].join('\n\n') + '\n';
}

async function releasePublicKey() {
  const source = await readFile('apps/desktop/src-tauri/src/desktop_updates/feed.rs', 'utf8');
  const bytes = source.match(
    /const RELEASE_PUBLIC_KEY: \[u8; 32\] = \[((?:\s*0x[0-9a-f]{2},){32})\s*\];/,
  );
  requireCondition(bytes, 'Could not read the desktop updater public key from the Rust source.');
  return createPublicKey({
    key: Buffer.concat([
      Buffer.from('302a300506032b6570032100', 'hex'),
      Buffer.from(bytes[1].match(/[0-9a-f]{2}(?=,)/g).join(''), 'hex'),
    ]),
    format: 'der',
    type: 'spki',
  });
}

async function signRelease(tag, artifactRoot, releaseRoot, notesPath, option) {
  const targets = releaseTargets(option);
  const manifest = await validateManifest(tag);
  const configured = process.env.ISLUNE_RELEASE_SIGNING_KEY;
  // Do not include crypto parser input in an error or expose the key to child processes.
  delete process.env.ISLUNE_RELEASE_SIGNING_KEY;
  requireCondition(configured, 'The desktop-release signing secret is missing.');
  let key;
  try {
    key = createPrivateKey({
      key: Buffer.from(configured, 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
  } catch {
    throw new Error('The desktop-release signing secret is invalid.');
  }
  requireCondition(key.asymmetricKeyType === 'ed25519', 'The release key must be Ed25519.');
  const publicKey = createPublicKey(key).export({ format: 'jwk' }).x;
  const trusted = (await releasePublicKey()).export({ format: 'jwk' }).x;
  requireCondition(
    publicKey === trusted,
    'The signing secret does not match the public key included in the desktop app.',
  );
  await mkdir(releaseRoot, { recursive: true });
  const signatureFor = (data) => sign(null, data, key).toString('base64');
  const installers = [];
  for (const target of Object.keys(targets)) {
    const [platform, arch] = target.split('-');
    for (const { kind, name, label, recommended } of assetsFor(target, tag)) {
      const path = join(releaseRoot, name);
      await copyFile(join(artifactRoot, target, name), path);
      if (kind === 'apk') verifyAndroidPackage(path, tag, target);
      const size = (await stat(path)).size;
      requireCondition(size > 0 && size < 2 * 1024 ** 3, `Invalid size for ${name}.`);
      const digest = await hash(path);
      const signature = signatureFor(digest);
      const url = `https://github.com/${process.env.GITHUB_REPOSITORY}/releases/download/${tag}/${name}`;
      installers.push({
        platform,
        arch,
        kind,
        recommended,
        name,
        url,
        size,
        sha256: digest.toString('hex'),
        signature,
        label,
      });
      await writeFile(join(releaseRoot, name + '.sig'), signature + '\n');
    }
  }
  const path = join(releaseRoot, 'manifest.json');
  const contents =
    JSON.stringify(
      { ...manifest, installers: installers.map(({ label, ...item }) => item) },
      null,
      2,
    ) + '\n';
  requireCondition(
    Buffer.byteLength(contents) <= 1024 ** 2,
    'The release manifest exceeds the desktop updater size limit.',
  );
  await writeFile(path, contents);
  await writeFile(path + '.sig', signatureFor(Buffer.from(contents)) + '\n');
  await writeFile(notesPath, releaseNotes(manifest, installers, targets));
}

async function verifyRelease(tag, releaseRoot, option) {
  const targets = releaseTargets(option);
  const key = await releasePublicKey();
  const manifestPath = join(releaseRoot, 'manifest.json');
  const bytes = await readFile(manifestPath);
  const signature = await readFile(manifestPath + '.sig', 'utf8');
  requireCondition(
    verify(null, bytes, key, Buffer.from(signature.trim(), 'base64')),
    'The staged release manifest signature is invalid.',
  );
  const { schemaVersion, version, beta, releaseDate, installers } = JSON.parse(bytes);
  const parsed = releaseTag(tag);
  requireCondition(
    schemaVersion === 2 &&
      version === tag &&
      beta === Boolean(parsed.beta) &&
      validReleaseDate(releaseDate) &&
      Array.isArray(installers),
    'The staged release manifest does not match the release tag.',
  );
  const expected = Object.keys(targets).flatMap((target) =>
    assetsFor(target, tag).map((asset) => ({ ...asset, target })),
  );
  const available = await readdir(releaseRoot);
  const expectedFiles = new Set([
    'manifest.json',
    'manifest.json.sig',
    ...expected.flatMap(({ name }) => [name, name + '.sig']),
  ]);
  requireCondition(
    installers.length === expected.length &&
      available.length === expectedFiles.size &&
      available.every((name) => expectedFiles.has(name)),
    'The staged release assets do not match the expected installer set.',
  );
  for (const { name, target, kind, recommended } of expected) {
    const item = installers.find((installer) => installer.name === name);
    const path = join(releaseRoot, name);
    const digest = await hash(path);
    const detached = (await readFile(path + '.sig', 'utf8')).trim();
    if (kind === 'apk') verifyAndroidPackage(path, tag, target);
    requireCondition(
      item &&
        item.platform + '-' + item.arch === target &&
        item.kind === kind &&
        item.recommended === recommended &&
        item.size === (await stat(path)).size &&
        item.sha256 === digest.toString('hex') &&
        item.signature === detached &&
        verify(null, digest, key, Buffer.from(detached, 'base64')),
      `Staged installer failed SHA-256 or signature verification: ${name}.`,
    );
  }
  console.log(`Verified the signed manifest and ${expected.length} installers.`);
}

async function draft(tag, beta, releaseRoot, notesPath) {
  const files = (await readdir(releaseRoot)).map((name) => join(releaseRoot, name));
  const version = releaseTag(tag);
  requireCondition(beta === String(Boolean(version.beta)), 'The release channel and tag disagree.');
  const options = ['--title', tag, '--notes-file', notesPath, `--prerelease=${beta}`];
  const view = spawnSync('gh', ['release', 'view', tag, '--json', 'isDraft'], { encoding: 'utf8' });
  if (view.status === 0) {
    requireCondition(
      JSON.parse(view.stdout).isDraft,
      `${tag} is already published; it will not be overwritten.`,
    );
    execFileSync('gh', ['release', 'edit', tag, ...options], { stdio: 'inherit' });
    execFileSync('gh', ['release', 'upload', tag, '--clobber', ...files], { stdio: 'inherit' });
  } else {
    requireCondition(
      view.stderr?.toLowerCase().includes('release not found'),
      'Unable to query the existing GitHub Release.',
    );
    execFileSync(
      'gh',
      ['release', 'create', tag, '--draft', '--verify-tag', ...options, ...files],
      { stdio: 'inherit' },
    );
  }
}

const commands = {
  plan,
  'prepare-build': prepareBuild,
  'rpm-config': rpmConfig,
  'validate-plugins': validatePlugins,
  collect,
  sign: signRelease,
  verify: verifyRelease,
  draft,
};
requireCondition(Object.hasOwn(commands, command), 'Unknown desktop release command.');
await commands[command](...args);
