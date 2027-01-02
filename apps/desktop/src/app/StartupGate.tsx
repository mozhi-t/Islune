import { toast } from '../services/feedback';
import { Button, IsluneStar, Spinner, animateIsluneStar, useReducedUiMotion } from '@islune/ui';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { call } from '../services/core';
import {
  startupAnimation,
  useDesktopPreferences,
  type StartupAnimation,
} from '../shell/appearance';
import { playStartupParticles } from './startup-particles';
import '@islune/ui/recipes/startup.css';

const completedKey = 'islune.startup.complete';
type PluginStartupError = { code: string; message: string };
let startupRequest: Promise<PluginStartupError | null> | undefined;
let pluginWarningShown = false;

function loadStartup() {
  startupRequest ??= call<PluginStartupError | null>('startup_load').catch((failure) => {
    startupRequest = undefined;
    throw failure;
  });
  return startupRequest;
}

export function PluginStartupWarning() {
  useEffect(() => {
    if (!startupRequest && !('__ISLUNE_STARTUP_READY__' in window)) return;
    let active = true;
    void loadStartup().then(
      (error) => {
        if (!active || !error || pluginWarningShown) return;
        pluginWarningShown = true;
        const title =
          error.code === 'CATALOG_PLUGIN_SIGNATURE'
            ? '无法验证插件包的签名，请检查安装包来源'
            : '插件目录加载失败';
        toast.warning(title, { description: error.message, temporary: false, priority: 8 });
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, []);
  return null;
}

// The four ellipses and Gaussian blur from brand.svg, in the same coordinate system as the star.
const glowGeometry = [
  { cx: 332, cy: 453, rx: 180, ry: 189, fill: '#a4c7fc', opacity: 0.65 },
  { cx: 660, cy: 397, rx: 185, ry: 181, fill: '#c9aff6', opacity: 0.58 },
  { cx: 644, cy: 625, rx: 173, ry: 141, fill: '#f7cfd2', opacity: 0.58 },
  { cx: 369, cy: 660, rx: 144, ry: 123, fill: '#bae9f0', opacity: 0.5 },
] as const;
const glowBlur = 71;
const transitionGlow = glowGeometry.length - 1;

function glowSprite({ rx, ry, fill, opacity }: (typeof glowGeometry)[number], matte = false) {
  const transfer = matte
    ? '<feComponentTransfer><feFuncA type="linear" slope="3"/></feComponentTransfer>'
    : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-400 -400 800 800" width="160" height="160">
    <filter id="glow" x="-100%" y="-100%" width="300%" height="300%" color-interpolation-filters="sRGB">
      <feGaussianBlur stdDeviation="${glowBlur}"/>
      ${transfer}
    </filter>
    <ellipse rx="${rx}" ry="${ry}" fill="${fill}" fill-opacity="${matte ? 1 : opacity}" filter="url(#glow)"/>
  </svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

const glowSprites = glowGeometry.map((glow) => glowSprite(glow));
const coverSprite = glowSprite(glowGeometry[transitionGlow], true);

export function shouldShowStartup() {
  return '__ISLUNE_STARTUP__' in window && !sessionStorage.getItem(completedKey);
}

type Phase = 'intro' | 'loading' | 'mounting' | 'reveal' | 'done' | 'error';

export function StartupGate({ children }: { children: (onReady?: () => void) => ReactNode }) {
  const [phase, setPhase] = useState<Phase>('intro');
  const [error, setError] = useState('');
  const workspace = useRef<HTMLDivElement>(null);
  const mounted = phase === 'mounting' || phase === 'reveal' || phase === 'done';
  const preferences = useDesktopPreferences(mounted);
  const start = useCallback(() => setPhase('loading'), []);
  const reveal = useCallback(
    () => setPhase((current) => (current === 'mounting' ? 'reveal' : current)),
    [],
  );
  const finish = useCallback(() => {
    sessionStorage.setItem(completedKey, 'true');
    setPhase('done');
  }, []);

  useEffect(() => {
    if (phase !== 'loading') return;
    // Fetch code in parallel with native startup. Data stays behind the privacy gate.
    void import('../pages/dashboard/Dashboard').catch(() => {});
    let active = true;
    void loadStartup().then(
      () => {
        if (active) setPhase('mounting');
      },
      (failure: Error) => {
        if (!active) return;
        setError(failure.message);
        setPhase('error');
      },
    );
    return () => {
      active = false;
    };
  }, [phase]);

  return (
    <>
      {mounted && (
        <div ref={workspace} className="startup-workspace" inert={phase !== 'done'}>
          {children(phase === 'done' ? undefined : reveal)}
        </div>
      )}
      {phase !== 'done' && (
        <StartupScene
          phase={phase === 'reveal' && preferences.isPending ? 'mounting' : phase}
          error={error}
          animationStyle={startupAnimation(preferences.data)}
          reduceMotion={preferences.data?.reduceMotion}
          workspace={workspace}
          onStart={start}
          onFinish={finish}
        />
      )}
    </>
  );
}

export function StartupPreview({
  onClose,
  onCancel = onClose,
  mobile = false,
}: {
  onClose: () => void;
  onCancel?: () => void;
  mobile?: boolean;
}) {
  const [phase, setPhase] = useState<'intro' | 'loading' | 'reveal'>('intro');
  const start = useCallback(() => setPhase('loading'), []);
  const workspace = useRef<HTMLElement>(null);
  const preferences = useDesktopPreferences(true, mobile);

  useEffect(() => {
    if (phase !== 'loading') return;
    const timer = window.setTimeout(() => setPhase('reveal'), 900);
    return () => window.clearTimeout(timer);
  }, [phase]);

  // Wait for the previous modal to release its inert backdrop before
  // recording the state to restore at the end of the preview.
  useEffect(() => {
    const root = document.getElementById('root');
    if (!root) return;
    workspace.current = root;
    const focused = document.activeElement;
    const wasInert = root.inert;
    root.inert = true;
    function cancel(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
    window.addEventListener('keydown', cancel, true);
    return () => {
      window.removeEventListener('keydown', cancel, true);
      root.inert = wasInert;
      workspace.current = null;
      if (focused instanceof HTMLElement && focused.isConnected)
        focused.focus({ preventScroll: true });
    };
  }, [onCancel]);

  return createPortal(
    <StartupScene
      phase={phase === 'reveal' && preferences.isPending ? 'loading' : phase}
      error=""
      animationStyle={startupAnimation(preferences.data)}
      reduceMotion={preferences.data?.reduceMotion}
      workspace={workspace}
      onStart={start}
      onFinish={onClose}
    />,
    document.body,
  );
}

export function StartupScene({
  phase,
  error,
  animationStyle,
  reduceMotion = false,
  workspace,
  onStart,
  onFinish,
}: {
  phase: Exclude<Phase, 'done'>;
  error: string;
  animationStyle: StartupAnimation;
  reduceMotion?: boolean;
  workspace: RefObject<HTMLElement | null>;
  onStart: () => void;
  onFinish: () => void;
}) {
  const reduced = useReducedUiMotion() || reduceMotion;
  const scene = useRef<HTMLElement>(null);
  const background = useRef<HTMLDivElement>(null);
  const brand = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLDivElement>(null);
  const star = useRef<SVGSVGElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const lights = useRef<HTMLDivElement>(null);
  const ambient = useRef<SVGSVGElement>(null);
  const particles = useRef<HTMLCanvasElement>(null);
  const [indicatorHidden, setIndicatorHidden] = useState(false);
  const filterId = useId();
  const intro = phase === 'intro';
  const finishing = phase === 'reveal' && !indicatorHidden;
  const revealing = phase === 'reveal' && indicatorHidden;

  useLayoutEffect(() => {
    if (
      !intro ||
      !brand.current ||
      !mark.current ||
      !star.current ||
      !title.current ||
      !ambient.current
    )
      return;
    if (reduced) {
      onStart();
      return;
    }
    const markElement = mark.current;
    const titleElement = title.current;
    const ambientLight = ambient.current;
    const shift =
      (brand.current.getBoundingClientRect().width - markElement.getBoundingClientRect().width) / 2;
    markElement.style.setProperty('--startup-intro-shift', `${shift}px`);
    const easing =
      getComputedStyle(markElement).getPropertyValue('--ease-out').trim() || 'ease-out';
    let active = true;
    const animations = animateIsluneStar(star.current, {
      duration: 410,
      entrance: 275,
      stagger: 45,
    });
    void Promise.all(animations.map(({ finished }) => finished))
      .then(async () => {
        if (!active) return;
        const options: KeyframeAnimationOptions = { duration: 290, easing, fill: 'both' };
        const motion = [
          markElement.animate(
            [{ transform: `translateX(${shift}px)` }, { transform: 'translateX(0)' }],
            options,
          ),
          titleElement.animate(
            [
              { opacity: 0, transform: 'translateX(-72%)' },
              { opacity: 1, transform: 'translateX(0)' },
            ],
            options,
          ),
          ambientLight.animate(
            [
              { opacity: 0, transform: 'scale(.82)' },
              { opacity: 1, transform: 'scale(1)' },
            ],
            { ...options, duration: 240, delay: 32 },
          ),
        ];
        animations.push(...motion);
        await Promise.all(motion.map(({ finished }) => finished));
        if (active) onStart();
      })
      .catch(() => {});
    return () => {
      active = false;
      animations.forEach((animation) => animation.cancel());
      markElement.style.removeProperty('--startup-intro-shift');
    };
  }, [intro, reduced, onStart]);

  useLayoutEffect(() => {
    if (!finishing || !feedback.current) return;
    const fade = feedback.current.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: reduced ? 120 : 200,
      easing: 'ease-out',
      fill: 'forwards',
    });
    void fade.finished.then(() => setIndicatorHidden(true)).catch(() => {});
    return () => fade.cancel();
  }, [finishing, reduced]);

  useLayoutEffect(() => {
    if (!revealing || !scene.current || !mark.current || !lights.current) return;
    const root = scene.current;
    if (
      !reduced &&
      animationStyle === 'particles' &&
      particles.current &&
      brand.current &&
      background.current &&
      workspace.current
    ) {
      const stop = playStartupParticles(
        particles.current,
        root,
        brand.current,
        background.current,
        workspace.current,
        onFinish,
      );
      if (stop) return stop;
    }
    const animations =
      reduced || animationStyle === 'particles'
        ? [root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: 'forwards' })]
        : revealThroughGlows(root, mark.current, lights.current, [
            background.current,
            star.current,
            title.current,
          ]);
    let active = true;
    void Promise.all(animations.map(({ finished }) => finished))
      .then(() => {
        if (active) onFinish();
      })
      .catch(() => {});
    return () => {
      active = false;
      animations.forEach((animation) => animation.cancel());
    };
  }, [revealing, reduced, animationStyle, workspace, onFinish]);

  return (
    <main
      ref={scene}
      className="startup-splash"
      data-tauri-drag-region="deep"
      data-phase={finishing ? 'finishing' : phase}
      data-animation={animationStyle}
      data-reduced={reduced}
      aria-busy={phase === 'loading' || phase === 'mounting'}
    >
      <div ref={background} className="startup-background" />
      <div ref={brand} className="startup-brand">
        <div ref={mark} className="startup-mark">
          <div ref={lights} className="startup-lights" aria-hidden="true">
            <svg ref={ambient} className="startup-ambient" viewBox="112 112 800 800">
              <defs>
                <filter
                  id={`${filterId}-diffusion`}
                  x="-100%"
                  y="-100%"
                  width="300%"
                  height="300%"
                  colorInterpolationFilters="sRGB"
                >
                  <feGaussianBlur stdDeviation={glowBlur} />
                </filter>
                <filter
                  id={`${filterId}-center`}
                  x="-60%"
                  y="-60%"
                  width="220%"
                  height="220%"
                  colorInterpolationFilters="sRGB"
                >
                  <feGaussianBlur stdDeviation="49" />
                </filter>
              </defs>
              <g filter={`url(#${filterId}-diffusion)`}>
                {glowGeometry.map((glow) => (
                  <ellipse key={glow.fill} {...glow} />
                ))}
              </g>
              <ellipse
                className="startup-ambient-center"
                cx="499"
                cy="456"
                rx="113"
                ry="107"
                opacity=".84"
                filter={`url(#${filterId}-center)`}
              />
            </svg>
            {glowGeometry.map(({ cx, cy, fill }, index) => (
              <span
                key={fill}
                style={{
                  transform: `translate(${(cx - 512) / 8}%, ${(cy - 512) / 8}%)`,
                  backgroundImage: glowSprites[index],
                }}
              >
                {index === transitionGlow && (
                  <i data-startup-matte="" style={{ backgroundImage: coverSprite }} />
                )}
              </span>
            ))}
          </div>
          <IsluneStar ref={star} />
        </div>
        <div className="startup-name-window">
          <h1 ref={title} className="startup-name">
            <strong lang="en">Islune</strong>
          </h1>
        </div>
      </div>
      {revealing && !reduced && animationStyle === 'particles' && (
        <canvas ref={particles} className="startup-particles" aria-hidden="true" />
      )}
      {!intro && !revealing && (
        <div ref={feedback} className="startup-feedback">
          {phase === 'error' ? (
            <>
              <p role="alert">{error}</p>
              <Button onClick={onStart}>重试</Button>
            </>
          ) : (
            <Spinner size="sm" color="current" aria-label="正在启动 Islune" />
          )}
        </div>
      )}
    </main>
  );
}

type Point = { x: number; y: number };

function pointOnCurve([start, first, second, end]: [Point, Point, Point, Point], t: number) {
  const u = 1 - t;
  return {
    x: u ** 3 * start.x + 3 * u ** 2 * t * first.x + 3 * u * t ** 2 * second.x + t ** 3 * end.x,
    y: u ** 3 * start.y + 3 * u ** 2 * t * first.y + 3 * u * t ** 2 * second.y + t ** 3 * end.y,
  };
}

function revealThroughGlows(
  scene: HTMLElement,
  mark: HTMLElement,
  lights: HTMLElement,
  surfaces: (Element | null)[],
) {
  const viewport = scene.getBoundingClientRect();
  const origin = mark.getBoundingClientRect();
  const centerX = origin.left + origin.width / 2 - viewport.left;
  const centerY = origin.top + origin.height / 2 - viewport.top;
  const approach = 650;
  const stagger = 200;
  // Each earlier glow clears the frame before the next one reaches the lens.
  const earlierPass = stagger - 10;
  const samples = 24;
  const elements = Array.from(lights.querySelectorAll('span'));
  const changeBackgroundAt = transitionGlow * stagger + approach;
  const coreRatio = Number(getComputedStyle(lights).getPropertyValue('--startup-glow-core-ratio'));
  const glows = elements.flatMap((glow, index) => {
    const { width, height } = viewport;
    const { cx, cy } = glowGeometry[index];
    const covers = index === transitionGlow;
    const pass = covers ? 480 : earlierPass;
    const duration = approach + pass;
    const start = {
      x: centerX + ((cx - 512) / 800) * origin.width,
      y: centerY + ((cy - 512) / 800) * origin.height,
    };
    const lens = { x: width * (0.56 + index * 0.017), y: height * (0.45 - index * 0.017) };
    const radius = glow.offsetWidth / 2;
    const farCorner = Math.hypot(lens.x, height - lens.y);
    const coverScale = (farCorner + 12) / (radius * coreRatio);
    const lensScale = coverScale * [0.26, 0.37, 0.4, 1.12][index];
    const scaleAt = (elapsed: number) =>
      1 + (lensScale - 1) * (Math.expm1(-2 * (elapsed / approach) ** 5) / Math.expm1(-2));
    const exitRadius = radius * scaleAt(duration);
    const exit = { x: width + exitRadius, y: -exitRadius };
    const towardLens: [Point, Point, Point, Point] = [
      start,
      { x: start.x, y: height * 1.05 },
      { x: lens.x - width * 0.27, y: height * 0.98 },
      lens,
    ];
    // Continue the incoming tangent at the lens so the wipe has no stop or direction change.
    const pastLens: [Point, Point, Point, Point] = [
      lens,
      {
        x: lens.x + (lens.x - towardLens[2].x) * (pass / approach),
        y: lens.y + (lens.y - towardLens[2].y) * (pass / approach),
      },
      { x: exit.x * 0.75 + lens.x * 0.25, y: exit.y * 0.75 + lens.y * 0.25 },
      exit,
    ];
    const frames = Array.from({ length: samples * 2 + 1 }, (_, frame) => {
      const approaching = frame <= samples;
      const t = approaching ? frame / samples : (frame - samples) / samples;
      const elapsed = approaching ? approach * t : approach + pass * t;
      const position = pointOnCurve(approaching ? towardLens : pastLens, t);
      const scale = scaleAt(elapsed);
      return {
        transform: `translate(${position.x - centerX}px, ${position.y - centerY}px) scale(${scale})`,
        offset: elapsed / duration,
      };
    });
    const options: KeyframeAnimationOptions = {
      duration,
      delay: index * stagger,
      fill: 'both',
    };
    // One stacking change per glow. Interpolating z-index repaints the scene every frame.
    const animations = [
      glow.animate(frames, options),
      glow.animate([{ zIndex: 1 }, { zIndex: elements.length + 2 - index }], {
        delay: index * stagger + approach * 0.58,
        duration: 1,
        fill: 'both',
      }),
    ];
    const matte = glow.querySelector('[data-startup-matte]');
    if (matte) {
      animations.push(
        matte.animate(
          [
            { opacity: 0 },
            { opacity: 0, offset: (approach * 0.66) / duration },
            { opacity: 1, offset: approach / duration },
            { opacity: 1 },
          ],
          options,
        ),
      );
    }
    return animations;
  });
  const wipe = surfaces.flatMap((surface) =>
    surface
      ? [
          surface.animate([{ opacity: 0 }, { opacity: 0 }], {
            duration: 1,
            delay: changeBackgroundAt,
            fill: 'forwards',
          }),
        ]
      : [],
  );
  return [...glows, ...wipe];
}
