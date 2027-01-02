import { createContext, useContext, type ComponentProps, type ComponentPropsWithRef } from 'react';
import { LoaderCircle } from 'lucide-react';
import { Button as HeroButton } from '@heroui/react';

export const FooterForm = createContext<string | undefined>(undefined);

export type ButtonProps = Omit<ComponentPropsWithRef<'button'>, 'slot'> & {
  slot?: ComponentProps<typeof HeroButton>['slot'];
  variant?: 'default' | 'primary' | 'ghost' | 'outline' | 'danger';
  outlineTone?: 'accent' | 'danger';
  busy?: boolean;
  isIconOnly?: boolean;
  preventFocusOnPress?: boolean;
};

export function Button({
  children,
  variant = 'default',
  outlineTone,
  busy,
  className = '',
  ...props
}: ButtonProps) {
  const footerForm = useContext(FooterForm);
  // Navigation rows and menu items use ghost buttons for their press behavior.
  // Keep those and controls with non-button semantics in their own visual styles.
  const mobileAction =
    variant !== 'ghost' &&
    (!props.role || props.role === 'button') &&
    props['aria-pressed'] === undefined &&
    typeof document !== 'undefined' &&
    document.documentElement.dataset.isluneDevice === 'mobile';
  const tone = variant === 'primary' ? 'accent' : variant === 'danger' ? 'danger' : undefined;
  return (
    <HeroButton
      {...(props as ComponentProps<typeof HeroButton>)}
      form={props.form ?? footerForm}
      type={props.type ?? 'button'}
      aria-busy={busy || props['aria-busy']}
      isDisabled={props.disabled || busy}
      isPending={busy}
      variant={mobileAction ? 'outline' : variant === 'default' ? 'secondary' : variant}
      data-outline-tone={outlineTone ?? (mobileAction ? tone : undefined)}
      className={`islune-button ${className}`}
      render={
        props.role
          ? (domProps) => (
              <button
                {...domProps}
                role={props.role}
                aria-selected={props['aria-selected']}
                aria-checked={props['aria-checked']}
              />
            )
          : undefined
      }
    >
      {busy && <LoaderCircle size={15} className="spin" aria-hidden="true" />}
      {(!busy || !props.isIconOnly) && children}
    </HeroButton>
  );
}
