import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  captureShortcutValue,
  formatShortcut,
  shortcutsQueryKey,
  shortcutValue,
  type StoredShortcuts,
} from '../../services/shortcuts';
import { tourPrompt, tourSteps } from './tour';
import { practiceAction, practicing, type TourSession } from './tourSession';
import { Spotlight } from './Spotlight';

interface Props {
  session: TourSession;
  finish: () => void;
  mode: 'first' | 'preview';
  home: boolean;
  openPanel?: 'search' | 'notifications';
}

export default function ProductTour({
  session: { state, send },
  mode,
  home,
  openPanel,
  finish,
}: Props) {
  const location = useLocation();
  const client = useQueryClient();
  const shortcuts = client.getQueryData<StoredShortcuts>(shortcutsQueryKey);
  const steps = tourSteps(
    home,
    formatShortcut(shortcutValue('search', shortcuts)),
    formatShortcut(captureShortcutValue(shortcuts)),
  );
  const index = Math.max(
    0,
    steps.findIndex((step) => step.page === state.page),
  );
  const step = steps[index];
  const initialLocation = useRef(location.key);
  const result = location.state?.settingsTarget;
  const prompt = tourPrompt(
    step,
    location.pathname,
    location.search,
    state.menu && practiceAction(state),
    location.key !== initialLocation.current && typeof result === 'string'
      ? '#' + CSS.escape(result)
      : undefined,
  );
  const upcoming = steps[index + 1]?.page;
  const last = !upcoming;
  const modal = !!openPanel || !!state.picking;

  // While a real HeroUI dialog owns focus, it also owns Escape and the instructions.
  // Continue only after the user has opened it and returned to the main window.
  const visited = useRef(false);
  useLayoutEffect(() => {
    if (openPanel === step.page) visited.current = true;
    else if (!modal && visited.current && upcoming) {
      visited.current = false;
      send({ type: 'go', page: upcoming });
    }
  }, [openPanel, modal, step.page, send, upcoming]);

  function back() {
    if (state.menu) send({ type: 'dismiss' });
    else if (index > 0) send({ type: 'go', page: steps[index - 1].page });
  }
  function next(missing: boolean) {
    if (!upcoming) return;
    const page = missing && (step.page === 'edit' || practicing(step.page)) ? 'sidebar' : upcoming;
    send({ type: 'go', page });
  }
  return createPortal(
    <Spotlight
      covered={modal}
      step={
        mode === 'preview' && prompt.page === 'done' && !prompt.action
          ? {
              ...prompt,
              text: home
                ? '你的主页布局已保留。点击「完成」返回开发者选项。'
                : '教程预演已结束。点击「完成」返回开发者选项。',
            }
          : prompt
      }
      menu={!!state.menu}
      counter={
        (mode === 'preview' ? '教程预演' : '新手教程') + ' · ' + (index + 1) + ' / ' + steps.length
      }
      first={!index}
      last={last}
      back={back}
      finish={finish}
      next={next}
    />,
    document.body,
  );
}
