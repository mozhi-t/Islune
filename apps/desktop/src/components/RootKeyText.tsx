import { Textarea } from '@islune/ui';

export const rootKeyPlaceholder = 'ISLUNE-RK1-XXXXX-XXXXX-XXXXX-XXXXX-…';

// Only older protected JSON exports need a passphrase alongside the pasted key.
// The core performs all decoding, validation and authentication.
export function needsProtectionPassphrase(value: string) {
  if (value.length > 8192 || !value.trimStart().startsWith('{')) return false;
  try {
    return JSON.parse(value).protected === true;
  } catch {
    return false;
  }
}

export function RootKeyText({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <Textarea
      aria-label="根秘钥"
      className="root-key-text"
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      rows={3}
      readOnly={!onChange}
      disabled={disabled}
      placeholder={rootKeyPlaceholder}
      value={value}
      onChange={onChange && ((event) => onChange(event.target.value))}
    />
  );
}
