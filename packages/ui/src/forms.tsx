import type { InputHTMLAttributes, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';

export function Textarea({
  className = '',
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`input ${className}`} />;
}

export function Select({ className = '', ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`input ${className}`} />;
}

export type CheckboxProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  variant?: 'default' | 'task';
};

export function Checkbox({ className = '', variant = 'default', ...props }: CheckboxProps) {
  return (
    <input
      {...props}
      type="checkbox"
      className={`${variant === 'task' ? 'task-check' : ''} ${className}`}
    />
  );
}
