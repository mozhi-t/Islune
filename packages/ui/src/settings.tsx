import { createContext, useContext, useId, type ReactNode, type InputHTMLAttributes } from 'react';
import { GlassSwitch } from './controls';

const SettingLabel = createContext<string | undefined>(undefined);

export interface SettingGroupProps {
  title: string;
  description?: string;
  children: ReactNode;
  action?: ReactNode;
  footer?: ReactNode;
  padded?: boolean;
}

export function SettingGroup({
  title,
  description,
  children,
  action,
  footer,
  padded = false,
}: SettingGroupProps) {
  const titleId = useId();
  return (
    <section className="setting-group" aria-labelledby={titleId}>
      <header className="setting-group-heading">
        <div>
          <h3 id={titleId} className="setting-group-title">
            {title}
          </h3>
          {description && <p className="setting-group-description">{description}</p>}
        </div>
        {action}
      </header>
      <div className={`setting-group-panel ${padded ? 'setting-group-panel-padded' : ''}`}>
        {children}
      </div>
      {footer && <div className="setting-group-footer">{footer}</div>}
    </section>
  );
}

export function SettingRow({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  const labelId = useId();
  return (
    <div className="setting-row">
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
    <GlassSwitch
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
