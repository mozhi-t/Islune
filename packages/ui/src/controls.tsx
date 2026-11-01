import { Slider as HeroSlider, Switch as HeroSwitch } from '@heroui/react';
import {
  forwardRef,
  useContext,
  useImperativeHandle,
  useRef,
  type ComponentProps,
  type InputHTMLAttributes,
} from 'react';
import { notifyNativeChange } from './native-change';
import { FieldLabelContext } from './field-context';

type NativeInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'size'>;

/** HeroUI owns pointer, keyboard, form and focus behavior. */
export const Switch = forwardRef<HTMLInputElement, NativeInputProps>(function Switch(
  {
    checked,
    defaultChecked,
    disabled,
    readOnly,
    required,
    onChange,
    className = '',
    name,
    value,
    ...props
  },
  forwardedRef,
) {
  const labelId = useContext(FieldLabelContext);
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(forwardedRef, () => input.current!, []);
  return (
    <HeroSwitch
      {...(props as ComponentProps<typeof HeroSwitch>)}
      inputRef={input}
      id={props.id ?? (labelId ? `${labelId}-control` : undefined)}
      aria-labelledby={props['aria-labelledby'] ?? (props['aria-label'] ? undefined : labelId)}
      name={name}
      value={String(value ?? 'on')}
      isSelected={checked}
      defaultSelected={defaultChecked}
      isDisabled={disabled}
      isReadOnly={readOnly}
      isRequired={required}
      className={`islune-switch ${className}`}
      onChange={(selected) => {
        if (input.current) {
          input.current.checked = selected;
          notifyNativeChange(input.current, onChange);
        }
      }}
    >
      <HeroSwitch.Content>
        <HeroSwitch.Control>
          <HeroSwitch.Thumb />
        </HeroSwitch.Control>
      </HeroSwitch.Content>
    </HeroSwitch>
  );
});

export interface SliderProps extends NativeInputProps {
  onValueCommit?: (value: number) => void;
}

export const Slider = forwardRef<HTMLInputElement, SliderProps>(function Slider(
  {
    value,
    defaultValue,
    min = 0,
    max = 100,
    step = 1,
    disabled,
    onChange,
    onValueCommit,
    className = '',
    name,
    onKeyDown,
    onKeyUp,
    onBlur,
    ...props
  },
  forwardedRef,
) {
  const labelId = useContext(FieldLabelContext);
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(forwardedRef, () => input.current!, []);
  return (
    <HeroSlider
      {...(props as ComponentProps<typeof HeroSlider>)}
      aria-labelledby={props['aria-labelledby'] ?? (props['aria-label'] ? undefined : labelId)}
      className={`islune-slider ${className}`}
      value={value === undefined ? undefined : Number(value)}
      defaultValue={defaultValue === undefined ? undefined : Number(defaultValue)}
      minValue={Number(min)}
      maxValue={Number(max)}
      step={step === 'any' ? 0.01 : Number(step)}
      isDisabled={disabled}
      onChange={(next) => {
        const current = Array.isArray(next) ? next[0]! : next;
        if (input.current) {
          input.current.value = String(current);
          notifyNativeChange(input.current, onChange);
        }
      }}
      onChangeEnd={(next) => onValueCommit?.(Array.isArray(next) ? next[0]! : next)}
    >
      <HeroSlider.Track>
        <HeroSlider.Fill />
        <HeroSlider.Thumb
          inputRef={input}
          name={name}
          onKeyDown={onKeyDown}
          onKeyUp={onKeyUp}
          onBlur={onBlur as ComponentProps<typeof HeroSlider.Thumb>['onBlur']}
        />
      </HeroSlider.Track>
    </HeroSlider>
  );
});
