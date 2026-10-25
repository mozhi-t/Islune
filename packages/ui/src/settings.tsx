import { createContext, useContext, useId, type ReactNode } from 'react';
import { GlassSwitch } from './controls';

const SettingLabel = createContext<string | undefined>(undefined);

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
}: {
  checked: boolean;
  onChange: (value: boolean) => unknown;
}) {
  const labelId = useContext(SettingLabel);
  return (
    <GlassSwitch
      aria-labelledby={labelId}
      checked={checked}
      onChange={(event) => {
        void onChange(event.target.checked);
      }}
    />
  );
}
