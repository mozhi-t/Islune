import { createContext, useContext, type ButtonHTMLAttributes } from 'react';
import { LoaderCircle } from 'lucide-react';

export const FooterForm = createContext<string | undefined>(undefined);

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'primary' | 'ghost' | 'danger';
  busy?: boolean;
};

export function Button({
  children,
  variant = 'default',
  busy,
  className = '',
  ...props
}: ButtonProps) {
  const footerForm = useContext(FooterForm);
  return (
    <button
      {...props}
      form={props.form ?? footerForm}
      type={props.type ?? 'button'}
      aria-busy={busy || props['aria-busy']}
      disabled={props.disabled || busy}
      className={`button button-${variant} ${className}`}
    >
      {busy && <LoaderCircle size={15} className="spin" aria-hidden="true" />}
      {children}
    </button>
  );
}
