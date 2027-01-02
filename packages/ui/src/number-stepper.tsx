import { Label, NumberField } from '@heroui/react';
import { ChevronDown, ChevronUp, Minus, Plus } from 'lucide-react';
import type { ComponentProps } from 'react';

export type NumberStepperProps = Omit<ComponentProps<typeof NumberField>, 'children'> & {
  label?: string;
  inputProps?: ComponentProps<typeof NumberField.Input>;
};

export function NumberStepper({
  label,
  inputProps,
  isDisabled,
  formatOptions,
  ...props
}: NumberStepperProps) {
  const fieldName = props['aria-label'] ?? label;
  const mobile =
    typeof document !== 'undefined' && document.documentElement.dataset.isluneDevice === 'mobile';
  return (
    <NumberField
      variant="secondary"
      isDisabled={isDisabled}
      incrementAriaLabel={fieldName ? `增加${fieldName}` : '增加数值'}
      decrementAriaLabel={fieldName ? `减少${fieldName}` : '减少数值'}
      formatOptions={{ maximumFractionDigits: 0, useGrouping: false, ...formatOptions }}
      {...props}
    >
      {label && <Label>{label}</Label>}
      <NumberField.Group
        className="numeric-field-group"
        onPointerDownCapture={isDisabled ? (event) => event.preventDefault() : undefined}
      >
        {mobile && (
          <NumberField.DecrementButton>
            <Minus size={18} aria-hidden="true" />
          </NumberField.DecrementButton>
        )}
        <NumberField.Input {...inputProps} />
        {mobile ? (
          <NumberField.IncrementButton>
            <Plus size={18} aria-hidden="true" />
          </NumberField.IncrementButton>
        ) : (
          <div className="numeric-field-stepper">
            <NumberField.IncrementButton>
              <ChevronUp size={13} aria-hidden="true" />
            </NumberField.IncrementButton>
            <NumberField.DecrementButton>
              <ChevronDown size={13} aria-hidden="true" />
            </NumberField.DecrementButton>
          </div>
        )}
      </NumberField.Group>
    </NumberField>
  );
}
