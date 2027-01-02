import { Button, Loading } from '@islune/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import type { Widget } from '../../desktop/src/pages/dashboard/layout';
import { call, localId } from './api';
import { connectSurface } from './surface';

type Props = {
  item: Widget;
  active: boolean;
  covered: number;
  update?: (value: Widget['settings']) => void;
  onRoute?: (value: string) => void;
};

export function MobileWidget({ item, active, covered, update, onRoute }: Props) {
  const anchor = useRef<HTMLDivElement>(null);
  const client = useQueryClient();
  const [near, setNear] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const position = useRef<() => void>(() => {});
  const handlers = useRef({ active, covered, update, onRoute });
  handlers.current = { active, covered, update, onRoute };
  const { widgetId, instanceId, pluginId } = item;
  const configure = !!update;
  // Changing a control must not reload its document, steal focus or reset selection.
  const initial = useRef(item.settings);
  const settings = JSON.stringify(configure ? initial.current : item.settings);

  useLayoutEffect(() => {
    const element = anchor.current!;
    let expire = 0;
    const observer = new IntersectionObserver(
      ([entry]) => {
        clearTimeout(expire);
        if (entry.isIntersecting) setNear(true);
        else expire = window.setTimeout(() => setNear(false), 1500);
      },
      { rootMargin: '80px' },
    );
    observer.observe(element);
    return () => {
      clearTimeout(expire);
      observer.disconnect();
    };
  }, []);
  useLayoutEffect(() => position.current(), [active, covered]);

  useLayoutEffect(() => {
    if (!near) return;
    const element = anchor.current!;
    const scroller = element.closest(configure ? '.dialog-body' : '.mobile-route');
    const nav = configure ? null : document.querySelector('.mobile-dock');
    const session = localId();
    let disposed = false;
    let ready = false;
    let opened = false;
    let pending = false;
    let dirty = false;
    let frame = 0;
    let last = '';
    let disconnect: (() => void) | undefined;
    let opening: Promise<void> | undefined;
    setStatus('loading');

    function bounds() {
      const { top, left, width, height, bottom } = element.getBoundingClientRect();
      const rect = scroller?.getBoundingClientRect();
      const dock = nav?.getBoundingClientRect();
      const clipTop = Math.max(0, Math.max(rect?.top ?? 0, handlers.current.covered) - top);
      const clipBottom = Math.max(
        0,
        bottom - Math.min(rect?.bottom ?? innerHeight, dock?.height ? dock.top : innerHeight),
      );
      const visible =
        ready && handlers.current.active && width > 0 && height > clipTop + clipBottom;
      return {
        top,
        left,
        width,
        height,
        clipTop,
        clipBottom,
        shown: visible,
        visible,
        scale: devicePixelRatio * (visualViewport?.scale ?? 1),
      };
    }
    function fail() {
      if (!disposed) {
        setStatus('error');
        ready = false;
      }
    }
    function move() {
      frame = 0;
      if (disposed || !opened) return;
      if (pending) {
        dirty = true;
        return;
      }
      const next = bounds();
      const key = JSON.stringify(next);
      if (last === key) return;
      last = key;
      pending = true;
      void call('plugin_position', { session, bounds: next })
        .catch(fail)
        .finally(() => {
          pending = false;
          if (dirty) {
            dirty = false;
            schedule();
          }
        });
    }
    function schedule() {
      if (!disposed && !frame) frame = requestAnimationFrame(move);
    }
    position.current = schedule;
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    if (nav) observer.observe(nav);
    if (scroller) observer.observe(scroller);
    scroller?.addEventListener('scroll', schedule, { passive: true });
    visualViewport?.addEventListener('resize', schedule);
    window.addEventListener('animationend', schedule, true);
    window.addEventListener('transitionend', schedule, true);
    const timeout = window.setTimeout(fail, 15000);
    void connectSurface(
      client,
      { pluginId },
      session,
      () => {
        clearTimeout(timeout);
        if (!disposed) {
          ready = true;
          setStatus('ready');
          schedule();
        }
      },
      () => {},
      (value) => {
        if (handlers.current.active) handlers.current.onRoute?.(value);
      },
      { update: configure ? (value) => handlers.current.update?.(value) : undefined },
    )
      .then((stop) => {
        if (disposed) {
          stop();
          return;
        }
        disconnect = stop;
        opening = call('plugin_open', {
          session,
          id: pluginId,
          bounds: bounds(),
          target: {
            kind: 'widget',
            widgetId,
            instanceId,
            settings: JSON.parse(settings),
            configure,
          },
        });
        return opening.then(() => {
          opened = true;
          schedule();
        });
      })
      .catch(fail);
    return () => {
      disposed = true;
      disconnect?.();
      position.current = () => {};
      observer.disconnect();
      clearTimeout(timeout);
      cancelAnimationFrame(frame);
      scroller?.removeEventListener('scroll', schedule);
      visualViewport?.removeEventListener('resize', schedule);
      window.removeEventListener('animationend', schedule, true);
      window.removeEventListener('transitionend', schedule, true);
      void opening?.then(() => call('plugin_close', { session })).catch(() => {});
    };
  }, [near, attempt, client, pluginId, widgetId, instanceId, settings, configure]);

  return (
    <div ref={anchor} className={configure ? 'mobile-widget-config' : 'mobile-widget-frame'}>
      {status === 'error' ? (
        <Button variant="outline" onClick={() => setAttempt((value) => value + 1)}>
          重新载入组件
        </Button>
      ) : status === 'loading' && near ? (
        <Loading />
      ) : null}
    </div>
  );
}
