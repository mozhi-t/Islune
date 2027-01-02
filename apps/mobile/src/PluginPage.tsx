import { Button, PageLoading } from '@islune/ui';
import { useQueryClient } from '@tanstack/react-query';
import { connectSurface, connectStandalone, setSurfaceActive } from './surface';
import { listen } from '@tauri-apps/api/event';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { PluginWidget } from '../../desktop/src/components/DeclarativePlugin';
import { call, localId, type PluginPage as Page } from './api';
import type { Direction } from './motion';

type PageProps = {
  page: Page;
  onClose: () => void;
  onRoute: (value: string) => void;
  anchor: RefObject<HTMLDivElement | null>;
  dock: RefObject<HTMLElement | null>;
  active: boolean;
  moving: boolean;
  covered: number;
  suspended: boolean;
  blocked: boolean;
  direction: Direction;
  vertical: boolean;
  reduced: boolean;
};

export function PluginPageLoading() {
  return (
    <div className="mobile-page mobile-plugin-loading">
      <PageLoading size={72} />
    </div>
  );
}

function PluginCover({ painted = false }: { painted?: boolean }) {
  return (
    <div className="mobile-plugin-cover" data-painted={painted} aria-hidden={painted || undefined}>
      {!painted && <PluginPageLoading />}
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
          heading={page.title}
          payload={page.payload}
          backgroundWidget={!active}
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
  onClose,
  onRoute,
  anchor,
  dock,
  active,
  moving,
  covered,
  suspended,
  blocked,
  direction,
  vertical,
  reduced,
}: PageProps) {
  const client = useQueryClient();
  const handlers = useRef({ onClose, onRoute });
  handlers.current = { onClose, onRoute };
  const update = useRef<() => void>(() => {});
  const session = useRef<string | undefined>(undefined);
  const [status, setStatus] = useState<Status>({ type: 'opening' });
  const [retry, setRetry] = useState(0);
  const [painted, setPainted] = useState(false);
  const [started, setStarted] = useState(active && !blocked);
  if (active && !blocked && !started) setStarted(true);
  const preview = active && moving && vertical;
  const visible = status.type === 'ready' && active && !moving;
  const shown = visible && !suspended;
  const presentation = useRef({
    active,
    visible,
    shown,
    direction,
    vertical,
    reduced,
    clipTop: covered,
  });

  useLayoutEffect(() => {
    presentation.current = {
      active,
      visible,
      shown,
      direction,
      vertical,
      reduced,
      clipTop: covered,
    };
    if (session.current) setSurfaceActive(session.current, active);
    if (visible) setPainted(true);
    update.current();
  }, [active, visible, shown, direction, vertical, reduced, covered]);

  useLayoutEffect(() => {
    const element = anchor.current;
    const nav = dock.current;
    if (!element || !nav || !started) return;
    const id = localId();
    session.current = id;
    setSurfaceActive(id, presentation.current.active);
    let disposed = false;
    let open = false;
    let pending = 0;
    let last = '';
    let stop: (() => void) | undefined;
    let disconnect: (() => void) | undefined;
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
      if (page.embedded && payload.status === 'ready') return;
      clearTimeout(timeout);
      if (payload.status === 'ready') {
        disconnect?.();
        disconnect = connectStandalone(id);
        setStatus({ type: 'ready' });
      } else fail('无法载入插件页面，请重试。');
    })
      .then(async (unlisten) => {
        if (disposed) {
          unlisten();
          return;
        }
        stop = unlisten;
        if (page.embedded) {
          disconnect = await connectSurface(
            client,
            page,
            id,
            () => {
              clearTimeout(timeout);
              if (!disposed) setStatus({ type: 'ready' });
            },
            () => handlers.current.onClose(),
            (value) => handlers.current.onRoute(value),
          );
          if (disposed) {
            disconnect();
            return;
          }
        }
        const initial = bounds();
        last = JSON.stringify(initial);
        opening = call('plugin_open', {
          id: page.pluginId,
          target: { kind: 'page', pageId: page.id, route: page.route, settings: page.settings },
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
      session.current = undefined;
      setSurfaceActive(id, false);
      update.current = () => {};
      observer.disconnect();
      stop?.();
      disconnect?.();
      visualViewport?.removeEventListener('resize', resize);
      visualViewport?.removeEventListener('scroll', resize);
      clearTimeout(timeout);
      cancelAnimationFrame(pending);
      void opening?.then(() => call('plugin_close', { session: id })).catch(() => {});
    };
  }, [
    anchor,
    dock,
    started,
    page.pluginId,
    page.id,
    page.embedded,
    page.route,
    page.settings,
    page.takeCommand,
    page.payload,
    retry,
    client,
  ]);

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
