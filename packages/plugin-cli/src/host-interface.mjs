// extism-js only generates host trampolines for functions present in its input
// declarations. Supply the standard bridge without changing plugin sources.
export function hostInterface(declarations) {
  const source = declarations.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, ' ');
  if (/\bdeclare\s+module\s+['"]extism:host['"]/.test(source)) return declarations;
  const type = /\btype\s+I64\s*=/.test(source) ? '' : 'declare type I64 = bigint;\n';
  return (
    type +
    declarations +
    `
declare module 'extism:host' {
  interface user { islune_request(ptr: I64): I64; }
}
`
  );
}

export function assertHostImport(wasm) {
  const imports = WebAssembly.Module.imports(new WebAssembly.Module(wasm));
  if (
    !imports.some(
      ({ module, name, kind }) =>
        module === 'extism:host/user' && name === 'islune_request' && kind === 'function',
    )
  )
    throw new Error(
      'Missing islune_request import. Check the extism:host interface in src/plugin.d.ts.',
    );
}
