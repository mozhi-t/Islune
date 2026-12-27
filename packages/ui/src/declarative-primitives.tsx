import { Card as HeroCard } from '@heroui/react';
import { Children, isValidElement, type ReactNode } from 'react';
import { FieldVariantContext } from './field-context';
import { Circle } from 'lucide-react';
import { resolveIcon } from './resolve-icon';

export function Text({
  text,
  variant = 'body',
  muted = false,
}: {
  text: string;
  variant?: 'body' | 'caption' | 'heading' | 'display';
  muted?: boolean;
}) {
  return (
    <p className={`plugin-ui-text plugin-ui-text-${variant} ${muted ? 'muted' : ''}`}>{text}</p>
  );
}

export function Icon({ name, label }: { name: string; label?: string }) {
  // Keep the original declarative aliases for existing plugin views.
  const key = name === 'calendar' ? 'calendar-days' : name === 'settings' ? 'settings-2' : name;
  const Symbol = resolveIcon(key) ?? Circle;
  return (
    <Symbol className="plugin-ui-icon" size={20} role="img" aria-label={label || name || '图标'} />
  );
}

export function Card({
  title,
  description,
  children,
}: {
  title?: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <HeroCard className="plugin-ui-card">
      {title && <h3>{title}</h3>}
      {description && <p className="muted plugin-ui-description">{description}</p>}
      <HeroCard.Content className="plugin-ui-card-content">
        <FieldVariantContext.Provider value="secondary">{children}</FieldVariantContext.Provider>
      </HeroCard.Content>
    </HeroCard>
  );
}

export function List({
  children,
  emptyText = '暂无内容',
}: {
  children?: ReactNode;
  emptyText?: string;
}) {
  const rows = Children.toArray(children);
  return rows.length ? (
    <ul className="plugin-ui-list">
      {rows.map((child, index) => (
        <li key={(isValidElement(child) && child.key) || index}>{child}</li>
      ))}
    </ul>
  ) : (
    <p className="muted">{emptyText}</p>
  );
}

export interface LayoutProps {
  children?: ReactNode;
  direction?: 'row' | 'column';
  gap?: number;
  align?: 'start' | 'center' | 'end' | 'stretch';
}

export function Layout({
  children,
  direction = 'column',
  gap = 10,
  align = 'stretch',
}: LayoutProps) {
  return (
    <div
      className="plugin-ui-layout"
      style={{
        flexDirection: direction,
        gap: Math.max(0, Math.min(48, Number.isFinite(gap) ? gap : 10)),
        alignItems: (
          { start: 'flex-start', end: 'flex-end', center: 'center', stretch: 'stretch' } as const
        )[align],
      }}
    >
      {children}
    </div>
  );
}
