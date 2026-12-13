import { Slot } from '@radix-ui/react-slot';
import { Button } from './button';
import type { ComponentPropsWithoutRef } from 'react';

export type NavigationItemProps = ComponentPropsWithoutRef<'button'> & {
  asChild?: boolean;
  'aria-label': string;
};

/** Shared navigation item. Use asChild to preserve a router link's native semantics. */
export function NavigationItem({
  asChild = false,
  className = '',
  type = 'button',
  ...props
}: NavigationItemProps) {
  const Component = asChild ? Slot : Button;
  return (
    <Component
      {...props}
      {...(!asChild ? { type } : {})}
      draggable={false}
      className={`nav-item ${className}`}
    />
  );
}
