/*
 * Spectral refraction integration adapted from AndroidLiquidGlass Shaders.kt.
 * Copyright 2025 Kyant
 * Licensed under the Apache License, Version 2.0:
 * https://www.apache.org/licenses/LICENSE-2.0
 * Distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND.
 * Full license and modifications: ../third-party/ and docs/design-system/glass-sources.md.
 * DOM filtering, pressure uniforms and caching are Islune's implementation.
 */
import {
  lensMap,
  lensTileMap,
  lensTiles,
  sheetTextureGeometry,
  type LensGeometry,
  type LensTile,
} from './glass-optics';
import { attachGlassMotion } from './glass-motion';
import { installDialogMotion } from './dialog-motion';

const namespace = 'http://www.w3.org/2000/svg';
const sheetSelector =
  '.dialog-lens, .toast, .glass-segmented__lens, .excalidraw .Modal__content, .excalidraw .ElementLinkDialog';
const sheetBoundarySelector =
  '.dialog-content, .toast, .excalidraw .Modal__content, .excalidraw .ElementLinkDialog';
const canvasDialogButton =
  '.excalidraw .Modal .Dialog__action-button, .excalidraw .Modal .ExcButton:not(.ExcButton--variant-icon), .excalidraw .ElementLinkDialog__actions button';
const canvasModalSelector = '.excalidraw .Modal__content';
const selector = `.button, .glass-switch__thumb, .glass-slider__thumb, .glass-segmented__thumb, ${sheetSelector}, ${canvasDialogButton}`;
type Kind = 'button' | 'control' | 'sheet';
interface Material {
  element: HTMLElement;
  kind: Kind;
  key?: string;
  motion?: () => void;
  decorations: HTMLElement[];
  pressure?: number;
  onPressure?: EventListener;
  tiles?: Map<string, EdgeTile>;
}
interface EdgeTile {
  wrapper: HTMLElement;
  surface: HTMLElement;
  key?: string;
}
interface Filter {
  id: string;
  node: SVGElement;
  users: number;
  textureKey?: string;
}
interface CanvasDialog {
  interior: HTMLElement;
  lens: HTMLElement;
  motion: ReturnType<typeof installDialogMotion>;
  onPointer: EventListener;
  onKey: EventListener;
  originalOpacity: string;
  originalClip: string;
  originalPhase: string | undefined;
}
let serial = 0;
const textures = new Map<string, string>();
const sheetMaps = new Map<string, ReturnType<typeof lensMap>>();
const tileTextures = new Map<
  string,
  { key: string; url: string; x: number; y: number; width: number; height: number }
>();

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
    // These canvases only encode CPU-generated displacement pixels. Keep their
    // backing on the CPU so the first toDataURL cannot stall on GPU readback.
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    context.putImageData(new ImageData(map.pixels, map.width, map.height), 0, 0);
    texture = canvas.toDataURL();
    textures.set(key, texture);
    if (textures.size > 64) textures.delete(textures.keys().next().value!);
  }
  return texture;
}
function tileTextureFor(geometry: LensGeometry, tile: LensTile, map: ReturnType<typeof lensMap>) {
  const key = JSON.stringify([
    geometry,
    tile.sourceX,
    tile.sourceY,
    tile.sourceWidth,
    tile.sourceHeight,
  ]);
  const cached = tileTextures.get(key);
  if (cached) return cached;
  const crop = lensTileMap(geometry, map, tile);
  const canvas = document.createElement('canvas');
  canvas.width = crop.width;
  canvas.height = crop.height;
  // Encoding each new crop needs CPU pixels, rather than a GPU-backed canvas
  // whose first synchronous toDataURL can block the opening animation.
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  context.putImageData(new ImageData(crop.pixels, crop.width, crop.height), 0, 0);
  const texture = {
    key,
    url: canvas.toDataURL(),
    x: crop.x,
    y: crop.y,
    width: crop.cssWidth,
    height: crop.cssHeight,
  };
  tileTextures.set(key, texture);
  if (tileTextures.size > 128) tileTextures.delete(tileTextures.keys().next().value!);
  return texture;
}
function makeFilter(
  geometry: LensGeometry,
  id: string,
  control = false,
  dispersion = 0.02,
  textureOverride?: string,
  bounded = false,
) {
  const region = { x: 0, y: 0, width: geometry.width, height: geometry.height };
  const clipped = bounded ? region : {};
  const filter = svgNode('filter', {
    id,
    'data-glass-filter': '',
    filterUnits: 'userSpaceOnUse',
    primitiveUnits: 'userSpaceOnUse',
    ...region,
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
  const texture = textureOverride ?? textureFor(geometry);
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
        ...clipped,
        in: 'SourceGraphic',
        in2: 'lens',
        scale: geometry.amount * 2 * [1 - dispersion, 1, 1 + dispersion][index]!,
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
        ...clipped,
        in: `${channel}-shift`,
        type: 'matrix',
        values: matrix.join(' '),
        result: channel,
      }),
    );
  }
  filter.append(
    svgNode('feBlend', { ...clipped, in: 'red', in2: 'green', mode: 'screen', result: 'rg' }),
    svgNode('feBlend', { ...clipped, in: 'rg', in2: 'blue', mode: 'screen', result: 'rgb' }),
    svgNode('feComposite', {
      ...clipped,
      in: 'rgb',
      in2: 'SourceGraphic',
      operator: 'in',
      result: 'optical',
    }),
    svgNode('feGaussianBlur', { ...clipped, in: 'optical', stdDeviation: 0.65 }),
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
  const canvasDialogs = new Map<HTMLElement, CanvasDialog>();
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
    if (material.tiles) {
      for (const tile of material.tiles.values()) {
        if (tile.key) {
          filters.get(tile.key)?.node.remove();
          filters.delete(tile.key);
        }
        tile.wrapper.remove();
      }
      material.tiles = undefined;
    }
    if (!material.key) return;
    const filter = filters.get(material.key);
    if (filter && --filter.users === 0) {
      filter.node.remove();
      filters.delete(material.key);
    }
    material.key = undefined;
  }
  function resizeSheet(filter: Filter, geometry: LensGeometry, sampling: LensGeometry) {
    // Keep one filter per expanding sheet. Rebuilding its SVG graph every frame
    // makes Chromium discard the backdrop pipeline and drops entrance frames.
    const textureKey = JSON.stringify(sampling);
    const image = filter.node.querySelector('feImage');
    if (image && filter.textureKey !== textureKey) {
      const texture = textureFor(sampling);
      if (!texture) return;
      image.setAttribute('href', texture);
      filter.textureKey = textureKey;
    }
    for (const node of [filter.node, ...(image ? [image] : [])]) {
      node.setAttribute('width', String(geometry.width));
      node.setAttribute('height', String(geometry.height));
    }
  }
  function updateTiles(material: Material, geometry: LensGeometry, sampling: LensGeometry) {
    if (material.key) release(material);
    const mapKey = JSON.stringify(sampling);
    let map = sheetMaps.get(mapKey);
    if (!map) {
      map = lensMap(sampling);
      sheetMaps.set(mapKey, map);
      if (sheetMaps.size > 4) sheetMaps.delete(sheetMaps.keys().next().value!);
    }
    const scaleX = geometry.width / sampling.width;
    const scaleY = geometry.height / sampling.height;
    const pixelRatio = owner.defaultView?.devicePixelRatio || 1;
    const snap = (value: number) => Math.round(value * pixelRatio) / pixelRatio;
    const ids: string[] = [];
    material.tiles ??= new Map();
    const layouts = lensTiles(sampling);
    const names = new Set(layouts.map((layout) => layout.name));
    for (const [name, tile] of material.tiles) {
      if (names.has(name)) continue;
      if (tile.key) {
        filters.get(tile.key)?.node.remove();
        filters.delete(tile.key);
      }
      tile.wrapper.remove();
      material.tiles.delete(name);
    }
    for (const layout of layouts) {
      let tile = material.tiles.get(layout.name);
      if (!tile) {
        const wrapper = owner.createElement('span');
        const surface = owner.createElement('span');
        wrapper.dataset.glassTile = layout.name;
        surface.dataset.glassTileSurface = layout.name;
        wrapper.setAttribute('aria-hidden', 'true');
        wrapper.style.cssText =
          'position:absolute;overflow:hidden;pointer-events:none;z-index:-2;background:transparent;border:0;box-shadow:none';
        surface.style.cssText =
          'position:absolute;pointer-events:none;background:transparent;border:0;box-shadow:none';
        wrapper.append(surface);
        material.element.append(wrapper);
        tile = { wrapper, surface };
        material.tiles.set(layout.name, tile);
      }
      const left = snap(layout.x * scaleX);
      const top = snap(layout.y * scaleY);
      const width = snap((layout.x + layout.width) * scaleX) - left;
      const height = snap((layout.y + layout.height) * scaleY) - top;
      if (width <= 0 || height <= 0) {
        tile.wrapper.style.display = 'none';
        continue;
      }
      tile.wrapper.style.display = '';
      tile.wrapper.style.left = `${left}px`;
      tile.wrapper.style.top = `${top}px`;
      tile.wrapper.style.width = `${width}px`;
      tile.wrapper.style.height = `${height}px`;
      const texture = tileTextureFor(sampling, layout, map);
      if (!texture) continue;
      const sourceX = texture.x * scaleX;
      const sourceY = texture.y * scaleY;
      const sourceWidth = texture.width * scaleX;
      const sourceHeight = texture.height * scaleY;
      tile.surface.style.left = `${sourceX - left}px`;
      tile.surface.style.top = `${sourceY - top}px`;
      tile.surface.style.width = `${sourceWidth}px`;
      tile.surface.style.height = `${sourceHeight}px`;
      let filter = tile.key && filters.get(tile.key);
      if (!filter) {
        const id = `islune-lens-${++serial}`;
        const node = makeFilter(
          { ...sampling, width: texture.width, height: texture.height },
          id,
          false,
          0.1,
          texture.url,
          true,
        );
        if (!node) continue;
        tile.key = `tile:${id}`;
        filter = { id, node, users: 1, textureKey: texture.key };
        filters.set(tile.key, filter);
        defs.append(node);
      }
      filter.node.setAttribute('width', String(sourceWidth));
      filter.node.setAttribute('height', String(sourceHeight));
      for (const node of filter.node.children) {
        if (node.tagName === 'feImage') {
          if (filter.textureKey !== texture.key) node.setAttribute('href', texture.url);
          node.setAttribute('width', String(sourceWidth));
          node.setAttribute('height', String(sourceHeight));
        } else {
          node.setAttribute('width', String(sourceWidth));
          node.setAttribute('height', String(sourceHeight));
        }
      }
      filter.textureKey = texture.key;
      tile.surface.style.setProperty('backdrop-filter', `url("#${filter.id}") saturate(1.15)`);
      tile.surface.style.setProperty(
        '-webkit-backdrop-filter',
        `url("#${filter.id}") saturate(1.15)`,
      );
      tile.surface.dataset.glassFilterId = filter.id;
      ids.push(filter.id);
    }
    material.element.dataset.glassRenderer = 'tiled';
    material.element.dataset.glassFilterId = ids[0] ?? '';
    material.element.dataset.glassFilterIds = ids.join(' ');
    material.element.style.setProperty('--liquid-filter', 'none');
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
    const nested = kind === 'button' && !!element.parentElement?.closest(sheetBoundarySelector);
    if (fallback || nested) {
      release(material);
      const scene = element.querySelector<HTMLElement>('.control-lens-scene');
      if (scene) scene.style.filter = 'none';
      element.dataset.glassRenderer = fallback ? 'frosted' : 'nested';
      delete element.dataset.glassFilterId;
      delete element.dataset.glassFilterIds;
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
    const navigation = element.matches('.glass-segmented__lens');
    const navigationThumb = element.matches('.glass-segmented__thumb');
    // Bottom-tab optics are specified for a 56px lens (10px depth / 14px
    // displacement). Scale that profile to the actual navigation lens instead
    // of enlarging a switch bevel until it overlaps the small label's center.
    const navigationRatio = height / 56;
    const switchLens = element.matches('.glass-switch__thumb');
    const geometry: LensGeometry = {
      width,
      height,
      radius,
      depth: navigation
        ? height * 0.1
        : kind === 'sheet'
          ? 18
          : kind === 'control'
            ? navigationThumb
              ? 10 * navigationRatio
              : switchLens
                ? 5
                : 10
            : 12,
      amount: navigation
        ? height * 0.08
        : kind === 'sheet'
          ? element.matches('.toast')
            ? 12
            : 24
          : kind === 'control'
            ? navigationThumb
              ? 14 * navigationRatio
              : switchLens
                ? 10
                : 14
            : 24,
      ...(kind === 'control' || navigation ? { sampling: 3 } : {}),
    };
    const sampling = kind === 'sheet' ? sheetTextureGeometry(geometry) : geometry;
    if (navigationThumb) element.style.setProperty('--control-rim-depth', `${geometry.depth}px`);
    // Compact menus use one backdrop readback. Edge tiles would composite the
    // translucent menu wash twice and expose a rectangular join with its center.
    if (
      kind === 'sheet' &&
      element.matches('.dialog-lens, .excalidraw .Modal__content') &&
      !element.matches('.floating-menu-lens')
    ) {
      updateTiles(material, geometry, sampling);
      return;
    }
    // A control owns its uniforms. Moving one switch must never bend another.
    const key =
      kind === 'sheet'
        ? (material.key ?? `sheet:${++serial}`)
        : JSON.stringify(geometry) +
          (kind === 'control' ? `:${(element.dataset.controlLensId ||= String(++serial))}` : '');
    if (material.key !== key) {
      release(material);
      let filter = filters.get(key);
      if (!filter) {
        const id = `islune-lens-${++serial}`;
        const node = makeFilter(
          sampling,
          id,
          kind === 'control',
          navigation
            ? 0.06
            : element.matches('.floating-menu-lens')
              ? 0
              : kind === 'sheet' && !element.matches('.toast')
                ? 0.1
                : 0.02,
        );
        if (!node) {
          element.dataset.glassRenderer = 'frosted';
          return;
        }
        if (navigation) node.querySelector('feGaussianBlur')?.setAttribute('stdDeviation', '0.2');
        // The navigation bevel refracts sharp content; only the rail is frosted.
        if (navigationThumb) node.querySelector('[data-control-blur]')?.remove();
        filter = {
          id,
          node,
          users: 0,
          ...(kind === 'sheet' ? { textureKey: JSON.stringify(sampling) } : {}),
        };
        defs.append(node);
        filters.set(key, filter);
      }
      filter.users++;
      material.key = key;
    }
    const filter = filters.get(key)!;
    if (kind === 'sheet') resizeSheet(filter, geometry, sampling);
    element.dataset.glassRenderer = 'refractive';
    element.dataset.glassFilterId = filter.id;
    const softness =
      kind === 'sheet'
        ? element.matches('.toast')
          ? ' blur(var(--glass-blur))'
          : ' blur(var(--dialog-backdrop-blur))'
        : '';
    element.style.setProperty('--liquid-filter', `url("#${filter.id}")${softness} saturate(1.15)`);
    if (kind === 'control') pressure(material, material.pressure ?? 0);
  }
  function pressure(material: Material, value: number) {
    const progress = Math.max(0, Math.min(1, value));
    material.pressure = progress;
    const filter = material.key && filters.get(material.key);
    if (!filter) return;
    const navigationThumb = material.element.matches('.glass-segmented__thumb');
    const amount = navigationThumb
      ? (14 * material.element.offsetHeight) / 56
      : material.element.matches('.glass-switch__thumb')
        ? 10
        : 14;
    for (const node of filter.node.querySelectorAll('feDisplacementMap'))
      node.setAttribute('scale', String(amount * 4 * progress));
    // Switches and sliders retain their optical softening. Navigation has no
    // blur node, so this only updates the other controls.
    filter.node
      .querySelector('[data-control-blur]')
      ?.setAttribute('stdDeviation', String(Math.max(0.65, 8 * (1 - progress))));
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
  function removeCanvasDialog(host: HTMLElement, adapter: CanvasDialog) {
    adapter.motion.dispose();
    host.removeEventListener('pointerdown', adapter.onPointer, true);
    host.removeEventListener('keydown', adapter.onKey, true);
    const material = materials.get(adapter.lens);
    if (material) remove(material);
    adapter.lens.remove();
    if (adapter.originalOpacity) adapter.interior.style.opacity = adapter.originalOpacity;
    else adapter.interior.style.removeProperty('opacity');
    if (adapter.originalClip) adapter.interior.style.clipPath = adapter.originalClip;
    else adapter.interior.style.removeProperty('clip-path');
    if (adapter.originalPhase === undefined) delete host.dataset.dialogPhase;
    else host.dataset.dialogPhase = adapter.originalPhase;
    canvasDialogs.delete(host);
  }
  function adaptCanvasDialog(host: HTMLElement) {
    const interior = host.querySelector<HTMLElement>(':scope > .Island');
    const previous = canvasDialogs.get(host);
    if (previous && previous.interior === interior && previous.lens.parentElement === host)
      return true;
    if (previous) removeCanvasDialog(host, previous);
    if (!interior) return false;
    const existing = materials.get(host);
    if (existing) remove(existing);
    // Excalidraw owns the Island. Never move or wrap that React-managed node;
    // only this empty sibling material belongs to the optical adapter.
    const lens = owner.createElement('div');
    lens.className = 'dialog-lens excalidraw-dialog-lens';
    lens.setAttribute('aria-hidden', 'true');
    host.append(lens);
    const originalOpacity = interior.style.opacity;
    const originalClip = interior.style.clipPath;
    const originalPhase = host.dataset.dialogPhase;
    const motion = installDialogMotion(host, { lens, interior });
    const onPointer: EventListener = (event) => {
      if (event.target instanceof Node && interior.contains(event.target)) motion.finish();
    };
    const onKey: EventListener = (event) => {
      if ((event as KeyboardEvent).key !== 'Escape') motion.finish();
    };
    canvasDialogs.set(host, {
      interior,
      lens,
      motion,
      onPointer,
      onKey,
      originalOpacity,
      originalClip,
      originalPhase,
    });
    host.addEventListener('pointerdown', onPointer, true);
    host.addEventListener('keydown', onKey, true);
    motion.setOpen(true);
    add(lens);
    return true;
  }
  function add(element: HTMLElement) {
    if (!element.isConnected) return;
    if (element.matches(canvasModalSelector) && adaptCanvasDialog(element)) return;
    if (materials.has(element)) return;
    // Canvas tools keep their own rendering and gestures. Only its modal surfaces
    // and bottom actions opt into the same material as the host's dialogs.
    if (
      element.closest('.excalidraw') &&
      !element.matches(`${sheetSelector}, ${canvasDialogButton}`)
    )
      return;
    const kind: Kind = element.matches(
      '.glass-switch__thumb, .glass-slider__thumb, .glass-segmented__thumb',
    )
      ? 'control'
      : element.matches(sheetSelector)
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
    delete material.element.dataset.glassFilterIds;
    delete material.element.dataset.controlLensId;
    material.element.style.removeProperty('--liquid-filter');
    materials.delete(material.element);
  }
  function scan(node: Element) {
    if (!node.isConnected) return;
    if (node instanceof HTMLElement && node.matches(selector)) add(node);
    for (const element of node.querySelectorAll<HTMLElement>(selector)) add(element);
  }
  scan(owner.body);
  const changed = new MutationObserver((records) => {
    let removed = false;
    let preferences = false;
    for (const record of records) {
      if (record.type === 'childList') {
        if (record.target instanceof HTMLElement && record.target.matches(canvasModalSelector))
          add(record.target);
        // React may replace the text content of an existing button. Restore only
        // our inert material layers, without adopting or moving React's content.
        const material = materials.get(record.target as HTMLElement);
        if (material) {
          for (const layer of material.decorations) {
            if (layer.parentElement !== material.element) material.element.append(layer);
          }
          for (const tile of material.tiles?.values() ?? []) {
            if (tile.wrapper.parentElement !== material.element)
              material.element.append(tile.wrapper);
          }
        }
        for (const node of record.addedNodes) if (node instanceof Element) scan(node);
        removed ||= record.removedNodes.length > 0;
      } else if (record.target === root) preferences = true;
      else if (record.target instanceof HTMLElement) {
        const adapter = canvasDialogs.get(record.target);
        if (adapter && !record.target.matches(canvasModalSelector))
          removeCanvasDialog(record.target, adapter);
        else if (record.target.matches(canvasModalSelector)) add(record.target);
        const material = materials.get(record.target);
        if (material) update(material);
      }
    }
    if (removed) {
      for (const [host, adapter] of canvasDialogs) {
        if (!host.isConnected) removeCanvasDialog(host, adapter);
      }
      for (const material of materials.values())
        if (!material.element.isConnected) remove(material);
    }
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
    for (const [host, adapter] of canvasDialogs) removeCanvasDialog(host, adapter);
    for (const material of materials.values()) remove(material);
    svg.remove();
  };
}
