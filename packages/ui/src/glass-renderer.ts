/*
 * Spectral refraction integration adapted from AndroidLiquidGlass Shaders.kt.
 * Copyright 2025 Kyant
 * Licensed under the Apache License, Version 2.0:
 * https://www.apache.org/licenses/LICENSE-2.0
 * Distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND.
 * Full license and modifications: ../third-party/ and docs/design-system/glass-sources.md.
 * DOM filtering, pressure uniforms and caching are Islune's implementation.
 */
import { lensMap, type LensGeometry } from './glass-optics';
import { attachGlassMotion } from './glass-motion';

const namespace = 'http://www.w3.org/2000/svg';
const selector = '.button, .dialog-content, .glass-switch__thumb, .glass-slider__thumb';
type Kind = 'button' | 'control' | 'sheet';
interface Material {
  element: HTMLElement;
  kind: Kind;
  key?: string;
  motion?: () => void;
  decorations: HTMLElement[];
  pressure?: number;
  onPressure?: EventListener;
}
interface Filter {
  id: string;
  node: SVGElement;
  users: number;
}
let serial = 0;
const textures = new Map<string, string>();

function svgNode(name: string, attributes: Record<string, string | number> = {}) {
  const node = document.createElementNS(namespace, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
}
function textureFor(geometry: LensGeometry) {
  const key = JSON.stringify(geometry);
  let texture = textures.get(key);
  if (!texture) {
    const map = lensMap(geometry);
    const canvas = document.createElement('canvas');
    canvas.width = map.width;
    canvas.height = map.height;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.putImageData(new ImageData(map.pixels, map.width, map.height), 0, 0);
    texture = canvas.toDataURL();
    textures.set(key, texture);
    if (textures.size > 64) textures.delete(textures.keys().next().value!);
  }
  return texture;
}
function makeFilter(geometry: LensGeometry, id: string, control = false) {
  const filter = svgNode('filter', {
    id,
    'data-glass-filter': '',
    filterUnits: 'userSpaceOnUse',
    primitiveUnits: 'userSpaceOnUse',
    x: 0,
    y: 0,
    width: geometry.width,
    height: geometry.height,
    'color-interpolation-filters': 'sRGB',
  });
  if (control) {
    // AndroidLiquidGlass Shaders.kt spectral weighting (Apache-2.0). Each
    // wavelength samples a different, position-dependent coordinate; white sums
    // to white. These are optical samples, not a painted rainbow border.
    const spectra = [
      [1, 1 / 3.5, 0, 0],
      [2 / 3, 1 / 3.5, 1 / 7, 0],
      [1 / 3, 1 / 3.5, 1 / 3.5, 0],
      [0, 0, 1 / 3.5, 0],
      [-1 / 3, 0, 1 / 3.5, 1 / 3],
      [-2 / 3, 0, 0, 1 / 3],
      [-1, 1 / 7, 0, 1 / 3],
    ];
    for (const [index, [dispersion, red, green, blue]] of spectra.entries()) {
      const texture = textureFor({ ...geometry, dispersion });
      if (!texture) return null;
      filter.append(
        svgNode('feImage', {
          href: texture,
          width: geometry.width,
          height: geometry.height,
          preserveAspectRatio: 'none',
          result: `lens-${index}`,
        }),
      );
      filter.append(
        svgNode('feDisplacementMap', {
          in: 'SourceGraphic',
          in2: `lens-${index}`,
          scale: 0,
          xChannelSelector: 'R',
          yChannelSelector: 'G',
          'data-refraction': index,
          result: `shift-${index}`,
        }),
      );
      filter.append(
        svgNode('feColorMatrix', {
          in: `shift-${index}`,
          type: 'matrix',
          values: `${red} 0 0 0 0 0 ${green} 0 0 0 0 0 ${blue} 0 0 0 0 0 0 1`,
          result: `color-${index}`,
        }),
      );
      if (index > 0)
        filter.append(
          svgNode('feComposite', {
            in: index === 1 ? 'color-0' : `sum-${index - 1}`,
            in2: `color-${index}`,
            operator: 'arithmetic',
            k2: 1,
            k3: 1,
            result: `sum-${index}`,
          }),
        );
    }
    filter.append(
      svgNode('feComposite', {
        in: 'sum-6',
        in2: 'SourceGraphic',
        operator: 'in',
        result: 'optical',
      }),
      svgNode('feGaussianBlur', { in: 'optical', stdDeviation: 8, 'data-control-blur': '' }),
    );
    return filter;
  }
  const texture = textureFor(geometry);
  if (!texture) return null;
  filter.append(
    svgNode('feImage', {
      href: texture,
      x: 0,
      y: 0,
      width: geometry.width,
      height: geometry.height,
      preserveAspectRatio: 'none',
      result: 'lens',
    }),
  );
  for (const [index, channel] of ['red', 'green', 'blue'].entries()) {
    filter.append(
      svgNode('feDisplacementMap', {
        in: 'SourceGraphic',
        in2: 'lens',
        scale: geometry.amount * 2 * [0.98, 1, 1.02][index]!,
        xChannelSelector: 'R',
        yChannelSelector: 'G',
        'data-refraction': channel,
        result: `${channel}-shift`,
      }),
    );
    const matrix = Array.from({ length: 20 }, () => 0);
    matrix[index * 6] = 1;
    // Compose channels with opaque alpha, then restore the backdrop's alpha once.
    // Keeping alpha in each screen blend darkens translucent nested backdrops.
    matrix[19] = 1;
    filter.append(
      svgNode('feColorMatrix', {
        in: `${channel}-shift`,
        type: 'matrix',
        values: matrix.join(' '),
        result: channel,
      }),
    );
  }
  filter.append(
    svgNode('feBlend', { in: 'red', in2: 'green', mode: 'screen', result: 'rg' }),
    svgNode('feBlend', { in: 'rg', in2: 'blue', mode: 'screen', result: 'rgb' }),
    svgNode('feComposite', { in: 'rgb', in2: 'SourceGraphic', operator: 'in', result: 'optical' }),
    svgNode('feGaussianBlur', { in: 'optical', stdDeviation: 0.65 }),
  );
  return filter;
}

/** Local DOM-backdrop lenses; no screen capture, WebGL scene mirror or idle render loop. */
export function installGlassRenderer(owner: Document) {
  const root = owner.documentElement;
  const reducedTransparency = matchMedia('(prefers-reduced-transparency: reduce)');
  const contrast = matchMedia('(prefers-contrast: more)');
  const forced = matchMedia('(forced-colors: active)');
  // SVG filters inside backdrop-filter currently have a reliable path in Chromium.
  // Other engines keep the complete frosted material and interaction semantics.
  const supported =
    /Chrom(?:e|ium)\/|Edg\//.test(navigator.userAgent) &&
    CSS.supports('backdrop-filter', 'url("#islune-glass")');
  const materials = new Map<HTMLElement, Material>();
  const filters = new Map<string, Filter>();
  const svg = svgNode('svg', {
    width: 0,
    height: 0,
    'aria-hidden': 'true',
    focusable: 'false',
    'data-glass-definitions': '',
  });
  const defs = svgNode('defs');
  svg.append(defs);
  svg.style.cssText = 'position:fixed;inset:0;pointer-events:none;overflow:hidden';
  owner.body.append(svg);

  function release(material: Material) {
    if (!material.key) return;
    const filter = filters.get(material.key);
    if (filter && --filter.users === 0) {
      filter.node.remove();
      filters.delete(material.key);
    }
    material.key = undefined;
  }
  function update(material: Material) {
    const { element, kind } = material;
    const fallback =
      !supported ||
      reducedTransparency.matches ||
      contrast.matches ||
      forced.matches ||
      root.classList.contains('reduce-transparency') ||
      root.classList.contains('high-contrast');
    const nested = kind === 'button' && !!element.parentElement?.closest('.dialog-content');
    if (fallback || nested) {
      release(material);
      const scene = element.querySelector<HTMLElement>('.control-lens-scene');
      if (scene) scene.style.filter = 'none';
      element.dataset.glassRenderer = fallback ? 'frosted' : 'nested';
      delete element.dataset.glassFilterId;
      element.style.removeProperty('--liquid-filter');
      return;
    }
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    if (!width || !height) return;
    const radius = Math.min(
      parseFloat(getComputedStyle(element).borderTopLeftRadius) || 16,
      width / 2,
      height / 2,
    );
    const geometry: LensGeometry = {
      width,
      height,
      radius,
      depth:
        kind === 'sheet'
          ? 18
          : kind === 'control'
            ? element.matches('.glass-switch__thumb')
              ? 5
              : 10
            : 12,
      amount:
        kind === 'sheet'
          ? 12
          : kind === 'control'
            ? element.matches('.glass-switch__thumb')
              ? 10
              : 14
            : 24,
      ...(kind === 'control' ? { sampling: 3 } : {}),
    };
    // A control owns its uniforms. Moving one switch must never bend another.
    const key =
      JSON.stringify(geometry) +
      (kind === 'control' ? `:${(element.dataset.controlLensId ||= String(++serial))}` : '');
    if (material.key !== key) {
      release(material);
      let filter = filters.get(key);
      if (!filter) {
        const id = `islune-lens-${++serial}`;
        const node = makeFilter(geometry, id, kind === 'control');
        if (!node) {
          element.dataset.glassRenderer = 'frosted';
          return;
        }
        filter = { id, node, users: 0 };
        defs.append(node);
        filters.set(key, filter);
      }
      filter.users++;
      material.key = key;
    }
    const filter = filters.get(key)!;
    element.dataset.glassRenderer = 'refractive';
    element.dataset.glassFilterId = filter.id;
    const softness = kind === 'sheet' ? ' blur(var(--glass-blur))' : '';
    element.style.setProperty('--liquid-filter', `url("#${filter.id}")${softness} saturate(1.15)`);
    if (kind === 'control') pressure(material, material.pressure ?? 0);
  }
  function pressure(material: Material, value: number) {
    const progress = Math.max(0, Math.min(1, value));
    material.pressure = progress;
    const filter = material.key && filters.get(material.key);
    if (!filter) return;
    const amount = material.element.matches('.glass-switch__thumb') ? 10 : 14;
    for (const node of filter.node.querySelectorAll('feDisplacementMap'))
      node.setAttribute('scale', String(amount * 4 * progress));
    filter.node
      .querySelector('[data-control-blur]')
      ?.setAttribute('stdDeviation', String(Math.max(0.25, 8 * (1 - progress))));
    material.element.dataset.glassRenderer = progress > 0.01 ? 'refractive' : 'rest';
    const scene = material.element.querySelector<HTMLElement>('.control-lens-scene');
    if (scene) scene.style.filter = progress > 0.01 ? `url("#${filter.id}")` : 'none';
  }
  const resize = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const material = materials.get(entry.target as HTMLElement);
      if (material) update(material);
    }
  });
  function add(element: HTMLElement) {
    if (materials.has(element) || element.closest('.excalidraw')) return;
    const kind: Kind = element.matches('.glass-switch__thumb, .glass-slider__thumb')
      ? 'control'
      : element.matches('.dialog-content')
        ? 'sheet'
        : 'button';
    const decorations = ['glass-rim', 'glass-sheen'].map((attribute) => {
      const layer = owner.createElement('span');
      layer.setAttribute(`data-${attribute}`, '');
      layer.setAttribute('aria-hidden', 'true');
      element.append(layer);
      return layer;
    });
    element.dataset.liquidGlass = kind;
    const material: Material = { element, kind, decorations };
    materials.set(element, material);
    if (kind === 'button') material.motion = attachGlassMotion(element);
    if (kind === 'control') {
      material.onPressure = ((event: CustomEvent<{ progress: number }>) =>
        pressure(material, event.detail.progress)) as EventListener;
      element.addEventListener('liquid-control-pressure', material.onPressure);
    }
    resize.observe(element);
    update(material);
  }
  function remove(material: Material) {
    material.motion?.();
    if (material.onPressure)
      material.element.removeEventListener('liquid-control-pressure', material.onPressure);
    resize.unobserve(material.element);
    release(material);
    for (const layer of material.decorations) layer.remove();
    delete material.element.dataset.liquidGlass;
    delete material.element.dataset.glassRenderer;
    delete material.element.dataset.glassFilterId;
    delete material.element.dataset.controlLensId;
    material.element.style.removeProperty('--liquid-filter');
    materials.delete(material.element);
  }
  function scan(node: Element) {
    if (node instanceof HTMLElement && node.matches(selector)) add(node);
    for (const element of node.querySelectorAll<HTMLElement>(selector)) add(element);
  }
  scan(owner.body);
  const changed = new MutationObserver((records) => {
    let removed = false;
    let preferences = false;
    for (const record of records) {
      if (record.type === 'childList') {
        // React may replace the text content of an existing button. Restore only
        // our inert material layers, without adopting or moving React's content.
        const material = materials.get(record.target as HTMLElement);
        if (material) {
          for (const layer of material.decorations) {
            if (layer.parentElement !== material.element) material.element.append(layer);
          }
        }
        for (const node of record.addedNodes) if (node instanceof Element) scan(node);
        removed ||= record.removedNodes.length > 0;
      } else if (record.target === root) preferences = true;
      else if (record.target instanceof HTMLElement) {
        const material = materials.get(record.target);
        if (material) update(material);
      }
    }
    if (removed)
      for (const material of materials.values())
        if (!material.element.isConnected) remove(material);
    if (preferences) refresh();
  });
  changed.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class'],
  });
  function refresh() {
    for (const material of materials.values()) update(material);
  }
  for (const media of [reducedTransparency, contrast, forced])
    media.addEventListener('change', refresh);
  return () => {
    changed.disconnect();
    resize.disconnect();
    for (const media of [reducedTransparency, contrast, forced])
      media.removeEventListener('change', refresh);
    for (const material of materials.values()) remove(material);
    svg.remove();
  };
}
