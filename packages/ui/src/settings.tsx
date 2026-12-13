import { createContext, useContext, useId, type ReactNode, type InputHTMLAttributes } from 'react';
import { Switch } from './controls';
import { FieldVariantContext } from './field-context';

const SettingLabel = createContext<string | undefined>(undefined);

export interface SettingGroupProps {
  id?: string;
  title: string;
  description?: string;
  children: ReactNode;
  action?: ReactNode;
  footer?: ReactNode;
  padded?: boolean;
  panel?: boolean;
}

export function SettingGroup({
  id,
  title,
  description,
  children,
  action,
  footer,
  padded = false,
  panel = true,
}: SettingGroupProps) {
  const titleId = useId();
  return (
    <section id={id} className="setting-group" aria-labelledby={titleId}>
      <header className="setting-group-heading">
        <div>
          <h3 id={titleId} className="setting-group-title">
            {title}
          </h3>
          {description && <p className="setting-group-description">{description}</p>}
        </div>
        {action}
      </header>
      <FieldVariantContext.Provider value="secondary">
        {panel ? (
          <div className={`setting-group-panel ${padded ? 'setting-group-panel-padded' : ''}`}>
            {children}
          </div>
        ) : (
          children
        )}
      </FieldVariantContext.Provider>
      {footer && <div className="setting-group-footer">{footer}</div>}
    </section>
  );
}

export function SettingRow({
  id,
  title,
  description,
  children,
}: {
  id?: string;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
}) {
  const labelId = useId();
  return (
    <div id={id} className="setting-row">
      <div>
        <strong id={labelId}>{title}</strong>
        {description && <p style={{ overflowWrap: 'anywhere' }}>{description}</p>}
      </div>
      <SettingLabel.Provider value={labelId}>{children}</SettingLabel.Provider>
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  disabled = false,
  ...props
}: {
  checked: boolean;
  onChange: (value: boolean) => unknown;
  disabled?: boolean;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'checked' | 'onChange'>) {
  const labelId = useContext(SettingLabel);
  return (
    <Switch
      {...props}
      disabled={disabled}
      aria-labelledby={labelId}
      checked={checked}
      onChange={(event) => {
        void onChange(event.target.checked);
      }}
    />
  );
}
