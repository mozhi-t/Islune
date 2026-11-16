import { Button } from '@islune/ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { PluginWidget } from '../../desktop/src/components/DeclarativePlugin';
import { call, localId, type PluginPage as Page } from './api';

export function PluginPage({ page, suspended }: { page: Page; suspended: boolean }) {
  if (!page.isolated) {
    return (
      <div className="mobile-page">
        <h1>{page.title}</h1>
        <PluginWidget pluginId={page.pluginId} entrypoint={page.entrypoint} />
      </div>
    );
  }
  return <NativePage page={page} suspended={suspended} />;
}

function NativePage({ page, suspended }: { page: Page; suspended: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const session = useRef<string | null>(null);
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;
  const update = useRef<() => void>(() => {});
  const [status, setStatus] = useState<'opening' | 'ready' | string>('opening');
  const [retry, setRetry] = useState(0);

  useLayoutEffect(() => {
    update.current();
  }, [suspended]);
  useLayoutEffect(() => {
    const element = frame.current!;
    const id = localId();
    session.current = id;
    let open = false;
    let pending = 0;
    let last = '';
    function bounds() {
      const { left, top, width, height } = element.getBoundingClientRect();
      return {
        left,
        top,
        width,
        height,
        scale: devicePixelRatio * (visualViewport?.scale ?? 1),
        shown: !suspendedRef.current,
      };
    }
    function resize() {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => {
        if (!open || session.current !== id) return;
        const current = bounds();
        const encoded = JSON.stringify(current);
        if (encoded === last) return;
        last = encoded;
        void call('plugin_position', { session: id, bounds: current }).catch(() => {});
      });
    }
    update.current = resize;
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    visualViewport?.addEventListener('resize', resize);
    visualViewport?.addEventListener('scroll', resize);
    setStatus('opening');
    const opening = call('plugin_open', {
      id: page.pluginId,
      pageId: page.id,
      session: id,
      bounds: bounds(),
    });
    void opening
      .then(() => {
        if (session.current !== id) return;
        open = true;
        setStatus('ready');
        resize();
      })
      .catch((error: Error) => {
        if (session.current === id) setStatus(error.message);
      });
    return () => {
      session.current = null;
      update.current = () => {};
      observer.disconnect();
      visualViewport?.removeEventListener('resize', resize);
      visualViewport?.removeEventListener('scroll', resize);
      cancelAnimationFrame(pending);
      void opening.then(() => call('plugin_close', { session: id })).catch(() => {});
    };
  }, [page.pluginId, page.id, retry]);

  return (
    <div
      ref={frame}
      className="mobile-plugin-frame"
      data-ready={status === 'ready'}
      aria-busy={status === 'opening'}
    >
      {status !== 'ready' && (
        <div className="mobile-page mobile-empty">
          <h1>{page.title}</h1>
          <p role="status">{status === 'opening' ? '正在打开插件…' : status}</p>
          {status !== 'opening' && (
            <Button onClick={() => setRetry((count) => count + 1)}>重试</Button>
          )}
        </div>
      )}
    </div>
  );
}
