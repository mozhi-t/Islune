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
  return (
    <HeroButton
      {...(props as ComponentProps<typeof HeroButton>)}
      form={props.form ?? footerForm}
      type={props.type ?? 'button'}
      aria-busy={busy || props['aria-busy']}
      isDisabled={props.disabled || busy}
      isPending={busy}
      variant={variant === 'default' ? 'secondary' : variant}
      data-outline-tone={outlineTone}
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
      {children}
    </HeroButton>
  );
}
