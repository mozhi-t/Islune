import { Button, Skeleton } from '@islune/ui';
import { listen } from '@tauri-apps/api/event';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { PluginWidget } from '../../desktop/src/components/DeclarativePlugin';
import { call, localId, type PluginPage as Page } from './api';
import type { Direction } from './motion';

type PageProps = {
  page: Page;
  anchor: RefObject<HTMLDivElement | null>;
  dock: RefObject<HTMLElement | null>;
  active: boolean;
  moving: boolean;
  suspended: boolean;
  blocked: boolean;
  direction: Direction;
  vertical: boolean;
  reduced: boolean;
};

export function PluginSkeleton() {
  return (
    <div className="mobile-page mobile-plugin-skeleton" role="status" aria-label="正在载入页面">
      <Skeleton animationType="none" className="mobile-skeleton-heading" />
      <div className="mobile-skeleton-group">
        <Skeleton animationType="none" className="mobile-skeleton-line" />
        <Skeleton animationType="none" className="mobile-skeleton-field" />
        <Skeleton animationType="none" className="mobile-skeleton-line" />
        <Skeleton animationType="none" className="mobile-skeleton-field" />
      </div>
      <div className="mobile-skeleton-group">
        <Skeleton animationType="none" className="mobile-skeleton-line" />
        <Skeleton animationType="none" className="mobile-skeleton-field" />
      </div>
    </div>
  );
}

function PluginCover({ painted = false }: { painted?: boolean }) {
  return (
    <div className="mobile-plugin-cover" data-painted={painted} aria-hidden={painted || undefined}>
      <PluginSkeleton />
    </div>
  );
}

export function PluginPage(props: PageProps) {
  const { page, active, moving, vertical } = props;
  if (page.isolated) return <NativePage {...props} />;
  const preview = active && moving && vertical;
  return (
    <div className="mobile-plugin-declarative">
      <div className="mobile-page" inert={preview}>
        <h1>{page.title}</h1>
        <PluginWidget
          pluginId={page.pluginId}
          entrypoint={page.entrypoint}
          loading={<PluginCover />}
        />
      </div>
      {vertical && <PluginCover painted={!preview} />}
    </div>
  );
}

type Load = { session: string; status: 'ready' | 'error' };
type Status = { type: 'opening' | 'ready' } | { type: 'error'; message: string };

function NativePage({
  page,
  anchor,
  dock,
  active,
  moving,
  suspended,
  blocked,
  direction,
  vertical,
  reduced,
}: PageProps) {
  const update = useRef<() => void>(() => {});
  const [status, setStatus] = useState<Status>({ type: 'opening' });
  const [retry, setRetry] = useState(0);
  const [painted, setPainted] = useState(false);
  const [started, setStarted] = useState(active && !blocked);
  if (active && !blocked && !started) setStarted(true);
  const preview = active && moving && vertical;
  const visible = status.type === 'ready' && active && !moving;
  const shown = visible && !suspended;
  const presentation = useRef({ visible, shown, direction, vertical, reduced });

  useLayoutEffect(() => {
    presentation.current = { visible, shown, direction, vertical, reduced };
    if (visible) setPainted(true);
    update.current();
  }, [visible, shown, direction, vertical, reduced]);

  useLayoutEffect(() => {
    const element = anchor.current;
    const nav = dock.current;
    if (!element || !nav || !started) return;
    const id = localId();
    let disposed = false;
    let open = false;
    let pending = 0;
    let last = '';
    let stop: (() => void) | undefined;
    let opening: Promise<unknown> | undefined;
    const fail = (message: string) => {
      if (!disposed) setStatus({ type: 'error', message });
    };

    function bounds() {
      const { left, top, width, height, bottom } = element!.getBoundingClientRect();
      const dockRect = nav!.getBoundingClientRect();
      return {
        left,
        top,
        width,
        height,
        dock:
          dockRect.width > 0 && dockRect.height > 0
            ? {
                left: dockRect.left - left,
                top: dockRect.top - top,
                width: dockRect.width,
                height: dockRect.height,
                bottomInset: Math.max(0, bottom - dockRect.top),
              }
            : null,
        scale: devicePixelRatio * (visualViewport?.scale ?? 1),
        ...presentation.current,
      };
    }
    function resize() {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => {
        if (!open || disposed) return;
        const current = bounds();
        const encoded = JSON.stringify(current);
        if (encoded === last) return;
        last = encoded;
        void call('plugin_position', { session: id, bounds: current }).catch((error: Error) => {
          fail(error.message);
        });
      });
    }

    update.current = resize;
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    observer.observe(nav);
    visualViewport?.addEventListener('resize', resize);
    visualViewport?.addEventListener('scroll', resize);
    const timeout = window.setTimeout(() => fail('插件页面未能及时显示，请重试。'), 15_000);
    void listen<Load>('mobile-plugin-load', ({ payload }) => {
      if (disposed || payload.session !== id) return;
      clearTimeout(timeout);
      if (payload.status === 'ready') setStatus({ type: 'ready' });
      else fail('无法载入插件页面，请重试。');
    })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
          return;
        }
        stop = unlisten;
        const initial = bounds();
        last = JSON.stringify(initial);
        opening = call('plugin_open', {
          id: page.pluginId,
          pageId: page.id,
          session: id,
          bounds: initial,
        });
        return opening.then(() => {
          if (disposed) return;
          open = true;
          resize();
        });
      })
      .catch((error: Error) => {
        clearTimeout(timeout);
        fail(error.message);
      });

    return () => {
      disposed = true;
      update.current = () => {};
      observer.disconnect();
      stop?.();
      visualViewport?.removeEventListener('resize', resize);
      visualViewport?.removeEventListener('scroll', resize);
      clearTimeout(timeout);
      cancelAnimationFrame(pending);
      void opening?.then(() => call('plugin_close', { session: id })).catch(() => {});
    };
  }, [anchor, dock, started, page.pluginId, page.id, retry]);

  return (
    <div className="mobile-plugin-frame" aria-busy={status.type === 'opening'}>
      {status.type === 'error' && !preview ? (
        <div className="mobile-page mobile-empty mobile-plugin-error">
          <h1>{page.title}</h1>
          <p role="alert">{status.message}</p>
          <Button
            onClick={() => {
              setPainted(false);
              setStatus({ type: 'opening' });
              setRetry((count) => count + 1);
            }}
          >
            重试
          </Button>
        </div>
      ) : (
        <PluginCover painted={painted && !preview} />
      )}
    </div>
  );
}
