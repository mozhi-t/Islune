import { Slot } from '@radix-ui/react-slot';
import type { ComponentPropsWithoutRef } from 'react';

export type NavigationItemProps = ComponentPropsWithoutRef<'button'> & {
  asChild?: boolean;
  'aria-label': string;
};

/** Shared rail lens. Use asChild to preserve a router link's native semantics. */
export function NavigationItem({
  asChild = false,
  className = '',
  type = 'button',
  ...props
}: NavigationItemProps) {
  const Component = asChild ? Slot : 'button';
  return (
    <Component
      {...props}
      {...(!asChild ? { type } : {})}
      draggable={false}
      data-glass-drag=""
      className={`button button-ghost nav-item ${className}`}
    />
  );
}
