import { forwardRef, lazy, Suspense } from 'react';
import { Circle, type LucideIcon, type LucideProps } from 'lucide-react';
import imports from 'lucide-react/dynamicIconImports.mjs';

type IconName = keyof typeof imports;
const components = new Map<IconName, LucideIcon>();
let names: Map<string, IconName> | undefined;

// FileText and file-text refer to the same icon. Resolve only keys supplied by
// Lucide, never import a path supplied by a plugin.
function iconName(value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 64) return;
  if (Object.hasOwn(imports, value)) return value as IconName;
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(value)) return;
  if (!names) {
    names = new Map();
    for (const key of Object.keys(imports) as IconName[]) {
      const compact = key.replaceAll('-', '');
      // Lucide places the canonical name before equivalent numeric aliases.
      if (!names.has(compact)) names.set(compact, key);
    }
  }
  return names.get(value.toLowerCase());
}

export function resolveIcon(value: unknown): LucideIcon | undefined {
  const name = iconName(value);
  if (!name) return;
  const cached = components.get(name);
  if (cached) return cached;

  const load: () => Promise<{ default: LucideIcon }> = imports[name];
  const Glyph = lazy(() => load().catch(() => ({ default: Circle })));
  const Icon = forwardRef<SVGSVGElement, LucideProps>((props, ref) => {
    const size = props.size ?? 24;
    return (
      <Suspense fallback={<svg aria-hidden="true" width={size} height={size} />}>
        <Glyph {...props} ref={ref} />
      </Suspense>
    );
  });
  Icon.displayName = `Lucide(${name})`;
  components.set(name, Icon);
  return Icon;
}
