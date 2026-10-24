import type { KeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './action-island.css';

/** Page-wide actions stay in one place while the content scrolls beneath them. */
export function PageActions({ children, label }: { children: ReactNode; label: string }) {
  if (!children) return null;

  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    if (!(event.target instanceof HTMLElement) || !event.target.closest('button, a')) return;
    const controls = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]'),
    ).filter((control) => control.getClientRects().length > 0);
    const current = controls.findIndex((control) => control.contains(event.target as Node));
    if (current < 0 || !controls.length) return;
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? controls.length - 1
          : (current + (event.key === 'ArrowRight' ? 1 : -1) + controls.length) % controls.length;
    event.preventDefault();
    controls[next]?.focus();
  }

  return createPortal(
    <div className="page-action-island" role="toolbar" aria-label={label} onKeyDown={moveFocus}>
      {children}
    </div>,
    document.body,
  );
}
