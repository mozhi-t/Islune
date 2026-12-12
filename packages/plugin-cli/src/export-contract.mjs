// extism-js 1.x generates indexed dispatch trampolines from this declaration.
// Every JS export must be present: an omitted name can redirect another export.
export function assertExportContract(exports, declaration, manifest) {
  const clean = declaration.replace(
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
    (_match, literal) => literal ?? ' ',
  );
  const module = /\bdeclare\s+module\s+(['"])main\1\s*\{/.exec(clean);
  if (!module) throw new Error('src/plugin.d.ts must declare module "main".');
  let depth = 1;
  let end = module.index + module[0].length;
  const start = end;
  for (; end < clean.length && depth; end++) {
    if (clean[end] === '{') depth++;
    if (clean[end] === '}') depth--;
  }
  if (depth) throw new Error('The main module in src/plugin.d.ts is not closed.');
  const body = clean.slice(start, end - 1).replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '');
  const declared = [...body.matchAll(/\bexport\s+function\s+([A-Za-z_$][\w$]*)\s*\(/g)].map(
    (match) => match[1],
  );
  if (new Set(declared).size !== declared.length)
    throw new Error('Duplicate export declarations in src/plugin.d.ts are not supported.');
  const actual = new Set(exports);
  const interfaceNames = new Set(declared);
  const missingInterface = [...actual].filter((name) => !interfaceNames.has(name));
  const missingSource = [...interfaceNames].filter((name) => !actual.has(name));
  if (missingInterface.length || missingSource.length) {
    throw new Error(
      `WASM export contract mismatch. Missing in src/plugin.d.ts: ${missingInterface.join(', ') || '(none)'}. Missing in src/index.ts: ${missingSource.join(', ') || '(none)'}. Export only callable entrypoints and declare every one.`,
    );
  }
  for (const action of manifest.entrypoints?.actions ?? []) {
    if (!actual.has(action))
      throw new Error(`Manifest action is not exported by the plugin: ${action}`);
  }
  for (const group of Object.values(manifest.contributes ?? {})) {
    if (!Array.isArray(group)) continue;
    for (const contribution of group) {
      if (typeof contribution?.entrypoint === 'string' && !actual.has(contribution.entrypoint)) {
        throw new Error(
          `Manifest entrypoint is not exported by the plugin: ${contribution.entrypoint}`,
        );
      }
    }
  }
}
