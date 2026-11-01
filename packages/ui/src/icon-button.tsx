import { Button, type ButtonProps } from './button';

export type IconButtonProps = ButtonProps & { 'aria-label': string };

/** Circular action button with HeroUI interaction and focus behavior. */
export function IconButton({ className = '', ...props }: IconButtonProps) {
  return <Button {...props} className={`icon-button ${className}`} />;
}
