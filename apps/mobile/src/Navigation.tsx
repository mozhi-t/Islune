import { Button, FloatingMenu, FloatingMenuItem } from '@islune/ui';
import { AppWindow, Box, Home, Settings, resolveIcon } from '@islune/ui/icons';
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useDockGestures } from './MobileGestures';
import type { GestureAction } from './gestures';
import type { PluginPage } from './api';
import { motionCurve } from './motion';

export function PluginIcon({ name, size = 21 }: { name?: string; size?: number }) {
  const Icon = resolveIcon(name) ?? Box;
  return <Icon size={size} aria-hidden="true" />;
}

type Identity = { key: string; title: string; icon?: string };
const appIdentity: Identity = { key: '', title: '应用' };

function AnimatedIdentity({ identity, reduced }: { identity: Identity; reduced: boolean }) {
  const [current, setCurrent] = useState(identity);
  const [outgoing, setOutgoing] = useState<Identity>();
  const layer = useRef<HTMLSpanElement>(null);
  const previous =
    current.key !== identity.key ||
    current.title !== identity.title ||
    current.icon !== identity.icon;
  if (previous) {
    setOutgoing(current);
    setCurrent(identity);
  }
  useLayoutEffect(() => {
    if (!outgoing || !layer.current) return;
    const elements = Array.from(layer.current.querySelectorAll<HTMLElement>('[data-part]'));
    const curve = motionCurve(layer.current);
    const effects = elements.map((element) => {
      const leaves = element.parentElement?.dataset.exit === 'true';
      const interrupted = element.getAnimations();
      const start = interrupted.length ? getComputedStyle(element) : undefined;
      const shift = element.dataset.part === 'icon' ? -9 : 9;
      const from = {
        opacity: start?.opacity ?? (leaves ? 1 : 0),
        filter: reduced ? 'none' : (start?.filter ?? (leaves ? 'none' : 'blur(1px)')),
        transform: reduced
          ? 'none'
          : (start?.transform ?? (leaves ? 'none' : `translateY(${-shift}px) scale(.9)`)),
      };
      interrupted.forEach((animation) => animation.cancel());
      return element.animate(
        [
          from,
          {
            opacity: leaves ? 0 : 1,
            filter: !reduced && leaves ? 'blur(1.5px)' : 'none',
            transform: reduced
              ? 'none'
              : leaves
                ? `translateY(${shift}px) scale(.94)`
                : 'translateY(0) scale(1)',
          },
        ],
        {
          duration: reduced ? 90 : leaves ? 135 : 176,
          delay: reduced || leaves ? 0 : 24,
          easing: curve,
          fill: 'both',
        },
      );
    });
    let active = true;
    void Promise.allSettled(effects.map((effect) => effect.finished)).then(() => {
      if (!active) return;
      effects.forEach((effect) => effect.cancel());
      setOutgoing((value) => (value === outgoing ? undefined : value));
    });
    return () => {
      active = false;
    };
  }, [current, outgoing, reduced]);

  const identityLayer = (value: Identity, exit: boolean) => (
    <span className="mobile-nav-identity" key={JSON.stringify(value)} data-exit={exit}>
      <span className="mobile-nav-icon" data-part="icon">
        {value.key ? <PluginIcon name={value.icon} /> : <AppWindow size={21} />}
      </span>
      <span className="mobile-nav-title" data-part="title">
        {value.title}
      </span>
    </span>
  );
  return (
    <span className="mobile-nav-stack" ref={layer} aria-hidden="true">
      {outgoing && identityLayer(outgoing, true)}
      {identityLayer(current, false)}
    </span>
  );
}

export function Navigation({
  dock,
  gesturesEnabled,
  onGesture,
  shortcuts,
  section,
  page,
  pages,
  hidden,
  menu,
  setMenu,
  visit,
  open,
  choose,
  reduced,
}: {
  dock: RefObject<HTMLElement | null>;
  gesturesEnabled: boolean;
  onGesture: (action: GestureAction) => void;
  shortcuts?: ReactNode;
  section: 'home' | 'apps' | 'settings';
  page: PluginPage | undefined;
  pages: PluginPage[];
  hidden: boolean;
  menu: boolean;
  setMenu: (open: boolean) => void;
  visit: (section: 'home' | 'settings') => void;
  open: () => void;
  choose: (page: PluginPage) => void;
  reduced: boolean;
}) {
  const gestures = useDockGestures(dock, gesturesEnabled && !hidden && !menu, onGesture);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return (
    <>
      <nav
        {...gestures}
        ref={dock}
        className="mobile-dock"
        data-section={section}
        data-reduced={reduced}
        aria-label="主导航"
        hidden={hidden}
      >
        <span className="mobile-dock-indicator" aria-hidden="true" />
        {shortcuts ?? (
          <Button
            className="mobile-nav-button"
            variant="ghost"
            aria-current={section === 'home' ? 'page' : undefined}
            onClick={() => visit('home')}
          >
            <Home size={21} aria-hidden="true" />
            <span>主页</span>
          </Button>
        )}
        <Button
          ref={setAnchor}
          className="mobile-nav-button"
          variant="ghost"
          aria-label={page ? `应用，${page.title}` : '应用'}
          aria-current={section === 'apps' ? 'page' : undefined}
          aria-expanded={section === 'apps' && pages.length > 0 ? menu : undefined}
          aria-haspopup={section === 'apps' && pages.length > 0 ? 'dialog' : undefined}
          onClick={open}
        >
          <AnimatedIdentity identity={page ?? appIdentity} reduced={reduced} />
        </Button>
        <Button
          className="mobile-nav-button"
          variant="ghost"
          aria-current={section === 'settings' ? 'page' : undefined}
          onClick={() => visit('settings')}
        >
          <Settings size={21} aria-hidden="true" />
          <span>设置</span>
        </Button>
      </nav>
      <FloatingMenu
        open={menu && !hidden}
        onOpenChange={setMenu}
        anchor={anchor}
        placement="top"
        label="切换应用"
        className="mobile-app-menu"
      >
        {pages.map((item) => (
          <FloatingMenuItem
            key={item.key}
            checked={item.key === page?.key}
            onSelect={() => choose(item)}
          >
            <PluginIcon name={item.icon} size={18} />
            <span className="mobile-menu-title">{item.title}</span>
          </FloatingMenuItem>
        ))}
      </FloatingMenu>
    </>
  );
}
