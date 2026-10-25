import { Button, type ButtonProps } from './button';
import './glass-icon-button.css';

export type GlassIconButtonProps = ButtonProps & { 'aria-label': string };

/** The host's 56px circular glass button. Placement and menus belong to its caller. */
export function GlassIconButton({ className = '', ...props }: GlassIconButtonProps) {
  return <Button {...props} className={`glass-icon-button ${className}`} />;
}
