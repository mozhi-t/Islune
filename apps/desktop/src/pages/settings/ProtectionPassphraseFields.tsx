import { Field, Input } from '@islune/ui';

export function canSavePassphrase(value: string, confirmation: string) {
  return !!value.trim() && [...value].length >= 12 && value === confirmation;
}

export function ProtectionPassphraseFields({
  value,
  confirmation,
  onChange,
  onConfirm,
  disabled,
  changing = false,
}: {
  value: string;
  confirmation: string;
  onChange: (value: string) => void;
  onConfirm: (value: string) => void;
  disabled?: boolean;
  changing?: boolean;
}) {
  const mismatch = !!confirmation && confirmation !== value;
  return (
    <>
      <Field label={changing ? '新保护口令' : '保护口令'} hint="至少 12 个字符，不能全为空白。">
        <Input
          type="password"
          autoComplete="new-password"
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
      </Field>
      <Field label={changing ? '确认新保护口令' : '确认保护口令'}>
        <Input
          type="password"
          autoComplete="new-password"
          value={confirmation}
          disabled={disabled}
          aria-invalid={mismatch || undefined}
          onChange={(event) => onConfirm(event.target.value)}
        />
        {mismatch && (
          <small className="error-text" role="alert">
            两次输入的保护口令不一致。
          </small>
        )}
      </Field>
    </>
  );
}
