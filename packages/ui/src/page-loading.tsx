import { useLayoutEffect, useRef, type CSSProperties, type Ref } from 'react';

export function animateIsluneStar(
  svg: SVGSVGElement,
  {
    duration,
    entrance,
    stagger,
    repeat = false,
  }: {
    duration: number;
    entrance: number;
    stagger: number;
    repeat?: boolean;
  },
) {
  const easing = getComputedStyle(svg).getPropertyValue('--ease-out').trim() || 'ease-out';
  const hidden = { opacity: 0, transform: 'var(--entry-transform)' };
  const assembled = { opacity: 1, transform: 'translate(0, 0)' };

  // A shared timeline reverses the stagger and movement together when repeating.
  return Array.from(svg.querySelectorAll('path'), (path, index) => {
    const start = index * stagger;
    return path.animate(
      [
        { ...hidden, offset: 0 },
        { ...hidden, offset: start / duration, easing },
        { ...assembled, offset: (start + entrance) / duration },
        { ...assembled, offset: 1 },
      ],
      {
        duration,
        direction: repeat ? 'alternate' : 'normal',
        iterations: repeat ? Infinity : 1,
        fill: 'both',
      },
    );
  });
}

export function IsluneStar({ ref }: { ref?: Ref<SVGSVGElement> }) {
  return (
    // Four contours from the desktop brand.svg, with the original gaps preserved.
    <svg
      className="islune-star"
      ref={ref}
      viewBox="112 112 800 800"
      aria-hidden="true"
      focusable="false"
    >
      <path
        className="page-loading-left"
        d="M 308.32 553.27 C 285.89 543.27 260.91 533.97 233 525 C 218 521 218 503 233 499 C 277.92 486.43 315.26 472.01 346.56 454.61 Q 332.18 507.68 308.32 553.27 Z"
      />
      <path
        className="page-loading-top"
        d="M 499 222 C 502 208 522 208 525 222 C 539.4 284.8 557.96 333.05 585.81 371.78 Q 582.15 382.83 577.68 398.31 Q 571.84 418.57 568.39 428.17 Q 562.83 443.64 556.03 455.12 Q 539.42 483.17 506.2 501.49 Q 467.26 522.98 447.32 556.65 Q 439.36 570.09 433.03 587.71 Q 429.31 598.04 423.26 619.04 Q 421.61 624.75 420.09 629.8 C 396.08 603.32 366.19 581.66 328.23 562.67 Q 357.89 505.75 373.38 437.95 C 441.05 390.93 475.54 324.3 499 222 Z"
      />
      <path
        className="page-loading-bottom"
        d="M 603.91 394.2 C 627.92 420.68 657.81 442.34 695.77 461.33 Q 666.11 518.25 650.62 586.05 C 582.95 633.07 548.46 699.7 525 802 C 522 816 502 816 499 802 C 484.6 739.2 466.04 690.95 438.19 652.22 Q 441.85 641.17 446.32 625.69 Q 452.16 605.43 455.61 595.83 Q 461.17 580.36 467.97 568.88 Q 484.58 540.83 517.8 522.51 Q 556.74 501.02 576.68 467.35 Q 584.64 453.91 590.97 436.29 Q 594.69 425.96 600.74 404.96 Q 602.39 399.25 603.91 394.2 Z"
      />
      <path
        className="page-loading-right"
        d="M 715.68 470.73 C 738.11 480.73 763.09 490.03 791 499 C 806 503 806 521 791 525 C 746.08 537.57 708.74 551.99 677.44 569.39 Q 691.82 516.32 715.68 470.73 Z"
      />
    </svg>
  );
}

export interface PageLoadingProps {
  size?: number | string;
  label?: string;
  className?: string;
  ref?: Ref<HTMLDivElement>;
}

export function PageLoading({
  size,
  label = '正在加载页面',
  className,
  ref,
}: PageLoadingProps = {}) {
  const star = useRef<SVGSVGElement>(null);

  useLayoutEffect(() => {
    if (!star.current) return;
    const animations = animateIsluneStar(star.current, {
      duration: 1100,
      entrance: 640,
      stagger: 65,
      repeat: true,
    });
    return () => animations.forEach((animation) => animation.cancel());
  }, []);

  return (
    <div
      ref={ref}
      className={className ? `page-loading ${className}` : 'page-loading'}
      role="status"
      aria-label={label}
      style={
        size === undefined
          ? undefined
          : ({
              '--page-loading-size': typeof size === 'number' ? `${size}px` : size,
            } as CSSProperties)
      }
    >
      <IsluneStar ref={star} />
    </div>
  );
}
