import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';
import { createHash } from 'node:crypto';
import { format, resolveConfig } from 'prettier';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'packages/plugin-cli/package.json'));
const { transform } = require('esbuild');
const slash = (path) => path.replaceAll('\\', '/');
async function files(directory) {
  return (
    await Promise.all(
      (await readdir(directory, { withFileTypes: true })).map((entry) =>
        entry.isDirectory() ? files(join(directory, entry.name)) : [join(directory, entry.name)],
      ),
    )
  )
    .flat()
    .sort();
}
function visit(node, callback) {
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'string') callback(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'type') continue;
    if (Array.isArray(value)) value.forEach((child) => visit(child, callback));
    else if (value && typeof value === 'object') visit(value, callback);
  }
}
function containsUI(node) {
  let found = false;
  visit(node, (item) => {
    if (item.type === 'CallExpression' && ['__uiNode', 'createElement'].includes(item.callee.name))
      found = true;
  });
  return found;
}
export function cssClasses(css) {
  const names = new Set();
  for (const [, selector] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)) {
    for (const [, name] of selector.matchAll(/\.([a-zA-Z_-][\w-]*)/g)) names.add(name);
  }
  return [...names].sort();
}
export async function scanUI() {
  const report = { host: [], shared: [], styles: [], nativeStyles: [], classes: [], vendors: {} };
  for (const [directory, output] of [
    ['apps/desktop/src', report.host],
    ['packages/ui/src', report.shared],
  ]) {
    for (const file of (await files(join(root, directory))).filter(
      (path) => path.endsWith('.tsx') && !path.includes('.test.'),
    )) {
      const { code } = await transform(await readFile(file, 'utf8'), {
        loader: 'tsx',
        jsx: 'transform',
        jsxFactory: '__uiNode',
        jsxFragment: '__uiFragment',
        target: 'es2022',
      });
      const ast = parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
      const imports = new Map();
      for (const node of ast.body)
        if (node.type === 'ImportDeclaration') {
          for (const specifier of node.specifiers)
            imports.set(specifier.local.name, node.source.value);
        }
      const components = [],
        tags = new Set(),
        classes = new Set(),
        used = new Set(),
        presentations = [];
      for (const statement of ast.body) {
        const node = statement.declaration ?? statement;
        if (
          ['FunctionDeclaration', 'ClassDeclaration'].includes(node.type) &&
          node.id &&
          (output === report.host || /^[A-Z]/.test(node.id?.name ?? '')) &&
          containsUI(node)
        )
          components.push(node.id.name);
        if (statement.type === 'ExportDefaultDeclaration' && !node.id && containsUI(node))
          components.push('default');
        if (node.type === 'VariableDeclaration')
          for (const declaration of node.declarations) {
            if (
              (output === report.host || /^[A-Z]/.test(declaration.id.name ?? '')) &&
              (containsUI(declaration.init) || declaration.init?.callee?.name === 'recipe')
            )
              components.push(declaration.id.name);
          }
      }
      visit(ast, (node) => {
        if (
          node.type !== 'CallExpression' ||
          !['__uiNode', 'createElement'].includes(node.callee.name)
        )
          return;
        presentations.push(code.slice(node.start, node.end));
        const tag = node.arguments[0];
        if (tag?.type === 'Literal' && typeof tag.value === 'string') tags.add(tag.value);
        if (tag?.type === 'Identifier' && imports.has(tag.name))
          used.add(`${imports.get(tag.name)}#${tag.name}`);
        for (const property of node.arguments[1]?.properties ?? []) {
          if (
            property.key?.name !== 'className' ||
            property.value?.type !== 'Literal' ||
            typeof property.value.value !== 'string'
          )
            continue;
          property.value.value
            .split(/\s+/)
            .filter(Boolean)
            .forEach((name) => classes.add(name));
        }
      });
      if (components.length)
        output.push({
          file: slash(relative(root, file)),
          components: components.sort(),
          nativeElements: [...tags].sort(),
          classNames: [...classes].sort(),
          imports: [...used].sort(),
          presentationHash: createHash('sha256').update(presentations.join('\n')).digest('hex'),
        });
    }
  }
  const publicStyles = await readFile(join(root, 'packages/ui/src/recipes.css'), 'utf8');
  const inventory = JSON.parse(
    await readFile(join(root, 'docs/plugin-development/ui-inventory.json'), 'utf8'),
  );
  for (const file of (await files(join(root, 'apps/desktop/src'))).filter((path) =>
    path.endsWith('.css'),
  )) {
    const content = await readFile(file, 'utf8');
    const source = slash(relative(root, file));
    if (Object.hasOwn(inventory.nativeStyles ?? {}, source)) {
      report.nativeStyles.push({
        source,
        hash: createHash('sha256').update(content).digest('hex'),
      });
      continue;
    }
    const match = content.trim().match(/^@import '@islune\/ui\/recipes\/([^']+)';$/);
    if (!match || !publicStyles.includes(`./recipes/${match[1]}`))
      throw new Error(`Desktop-only style: ${slash(relative(root, file))}`);
    const target = `packages/ui/src/recipes/${match[1]}`;
    report.styles.push({
      source: slash(relative(root, file)),
      target,
      classes: cssClasses(await readFile(join(root, target), 'utf8')),
    });
  }
  report.classes = [
    ...new Set([
      // These published SDK classes are provided by HeroUI even without local overrides.
      'button--danger',
      'button--primary',
      ...(
        await Promise.all(
          (await files(join(root, 'packages/ui/src')))
            .filter((path) => path.endsWith('.css'))
            .map(async (path) => cssClasses(await readFile(path, 'utf8'))),
        )
      ).flat(),
    ]),
  ].sort();
  for (const entry of report.host)
    for (const value of entry.imports) {
      const [module, name] = value.split('#');
      if (!module.startsWith('.') && module !== '@islune/ui')
        (report.vendors[module] ??= []).push(name);
    }
  for (const name of Object.keys(report.vendors))
    report.vendors[name] = [...new Set(report.vendors[name])].sort();
  return report;
}

export async function verifyUIInventory(report) {
  report ??= await scanUI();
  const inventory = JSON.parse(
    await readFile(join(root, 'docs/plugin-development/ui-inventory.json'), 'utf8'),
  );
  const discovered = report.host
    .flatMap((entry) => entry.components.map((name) => `${entry.file}#${name}`))
    .sort();
  const reviewed = Object.keys(inventory.compositions).sort();
  if (
    JSON.stringify(report.nativeStyles.map((item) => item.source).sort()) !==
    JSON.stringify(Object.keys(inventory.nativeStyles ?? {}).sort())
  )
    throw new Error('Native-only style inventory changed; review the platform exception.');
  for (const style of report.nativeStyles)
    if (inventory.nativeStyles[style.source].hash !== style.hash)
      throw new Error(`Native platform style changed; review ${style.source}.`);
  if (JSON.stringify(discovered) !== JSON.stringify(reviewed))
    throw new Error(
      `UI inventory changed; review and update ui-inventory.json. Missing: ${discovered.filter((name) => !reviewed.includes(name)).join(', ')}; stale: ${reviewed.filter((name) => !discovered.includes(name)).join(', ')}`,
    );
  for (const module of Object.keys(report.vendors))
    if (!inventory.dependencies[module]) throw new Error(`Unreviewed UI dependency: ${module}`);
  for (const source of report.host)
    if (inventory.presentations[source.file] !== source.presentationHash)
      throw new Error(
        `UI presentation changed; review ${source.file} and update its inventory hash.`,
      );
  const expected = `// Generated from the actual desktop styles by pnpm audit:ui --write-classes.\nexport const uiClassNames = ${JSON.stringify(report.classes, null, 2)} as const;\nexport type UiClassName = (typeof uiClassNames)[number];\n`;
  if (process.argv.includes('--write-classes')) {
    const filepath = join(root, 'packages/ui/src/style-catalog.ts');
    await writeFile(
      filepath,
      await format(expected, { ...(await resolveConfig(filepath)), filepath }),
    );
  } else {
    const current = await readFile(join(root, 'packages/ui/src/style-catalog.ts'), 'utf8');
    const values = current.match(/\[[\s\S]*?\]/)?.[0];
    if (
      !values ||
      JSON.stringify(JSON.parse(values.replaceAll("'", '"').replace(/,\s*\]/g, ']'))) !==
        JSON.stringify(report.classes)
    )
      throw new Error('Public UI style catalog is stale. Run pnpm audit:ui --write-classes.');
  }
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await scanUI();
  if (process.argv.includes('--scan')) {
    await writeFile(join(root, '.test-runtime/ui-inventory.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } else {
    await verifyUIInventory(report);
    console.log(
      `UI audit passed: ${report.host.reduce((n, entry) => n + entry.components.length, 0)} host compositions, ${report.shared.reduce((n, entry) => n + entry.components.length, 0)} shared components, ${report.styles.length} shared style sources, ${report.nativeStyles.length} native-only style sources, ${report.classes.length} public style classes.`,
    );
  }
}
