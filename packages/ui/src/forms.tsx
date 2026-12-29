import {
  Checkbox as HeroCheckbox,
  TextArea as HeroTextArea,
  Select as HeroSelect,
  Label as HeroLabel,
  ListBox,
} from '@heroui/react';
import {
  Children,
  Fragment,
  isValidElement,
  useContext,
  useRef,
  type ComponentProps,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { notifyNativeChange, retargetNativeEvent } from './native-change';
import { FieldLabelContext, FieldVariantContext } from './field-context';
import { SheetPopoverContext } from './sheet';

export function Textarea({
  className = '',
  variant,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { variant?: 'primary' | 'secondary' }) {
  const labelId = useContext(FieldLabelContext);
  const surfaceVariant = useContext(FieldVariantContext);
  return (
    <HeroTextArea
      {...props}
      variant={variant ?? surfaceVariant}
      id={props.id ?? (labelId ? `${labelId}-control` : undefined)}
      aria-labelledby={props['aria-labelledby'] ?? (props['aria-label'] ? undefined : labelId)}
      className={`islune-textarea ${className}`}
    />
  );
}

function textOf(children: ReactNode): string {
  return Children.toArray(children)
    .map((child) =>
      isValidElement<{ children?: ReactNode }>(child)
        ? textOf(child.props.children)
        : String(child ?? ''),
    )
    .join('');
}
function optionsOf(children: ReactNode): { value: string; label: string; disabled: boolean }[] {
  return Children.toArray(children).flatMap((child) => {
    if (
      !isValidElement<{ value?: string | number; children?: ReactNode; disabled?: boolean }>(child)
    )
      return [];
    if (child.type === Fragment || child.type === 'optgroup')
      return optionsOf(child.props.children).map((option) => ({
        ...option,
        disabled: option.disabled || !!child.props.disabled,
      }));
    return [
      {
        value: String(child.props.value ?? textOf(child.props.children)),
        label: textOf(child.props.children),
        disabled: !!child.props.disabled,
      },
    ];
  });
}

/** Retains the existing option-based SDK API over HeroUI's accessible listbox. */
export function Select({
  className = '',
  variant,
  children,
  value,
  defaultValue,
  onChange,
  disabled,
  required,
  name,
  autoFocus,
  id,
  onFocus,
  onBlur,
  onKeyDown,
  onKeyUp,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & {
  variant?: 'primary' | 'secondary';
  placeholder?: string;
}) {
  const labelId = useContext(FieldLabelContext);
  const root = useRef<HTMLDivElement>(null);
  const surfaceVariant = useContext(FieldVariantContext);
  const sheetPopover = useContext(SheetPopoverContext);
  const options = optionsOf(children);
  return (
    <HeroSelect
      {...(props as ComponentProps<typeof HeroSelect>)}
      variant={variant ?? surfaceVariant}
      ref={root}
      id={id}
      aria-label={props['aria-label']}
      aria-labelledby={props['aria-labelledby'] ?? (props['aria-label'] ? undefined : labelId)}
      aria-describedby={props['aria-describedby']}
      name={name}
      isDisabled={disabled}
      isRequired={required}
      className={`islune-select ${className}`}
      value={value === undefined ? undefined : String(value)}
      defaultValue={defaultValue === undefined ? options[0]?.value : String(defaultValue)}
      disabledKeys={options.filter((option) => option.disabled).map((option) => option.value)}
      onChange={(key) => {
        const native = root.current?.querySelector('select') ?? document.createElement('select');
        const next = String(key ?? '');
        if (!Array.from(native.options).some((option) => option.value === next))
          native.add(
            new Option(options.find((option) => option.value === next)?.label ?? next, next),
          );
        native.value = next;
        notifyNativeChange(native, onChange);
      }}
    >
      <HeroSelect.Trigger
        autoFocus={autoFocus}
        id={id ?? (labelId ? `${labelId}-control` : undefined)}
        onFocus={(event) => {
          const native = root.current?.querySelector('select');
          if (native) onFocus?.(retargetNativeEvent(event, native));
        }}
        onBlur={(event) => {
          const native = root.current?.querySelector('select');
          if (native) onBlur?.(retargetNativeEvent(event, native));
        }}
        onKeyDown={(event) => {
          const native = root.current?.querySelector('select');
          if (native) onKeyDown?.(retargetNativeEvent(event, native));
        }}
        onKeyUp={(event) => {
          const native = root.current?.querySelector('select');
          if (native) onKeyUp?.(retargetNativeEvent(event, native));
        }}
      >
        <HeroSelect.Value />
        <HeroSelect.Indicator />
      </HeroSelect.Trigger>
      {/* Keep the listbox interactive inside the sheet's modal boundary. */}
      <HeroSelect.Popover UNSTABLE_portalContainer={sheetPopover ?? undefined}>
        <ListBox>
          {options.map((option) => (
            <ListBox.Item id={option.value} key={option.value} textValue={option.label}>
              {option.label}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </HeroSelect.Popover>
    </HeroSelect>
  );
}

export type CheckboxProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  variant?: 'default' | 'task';
};
export function Checkbox({
  className = '',
  variant = 'default',
  children,
  checked,
  defaultChecked,
  onChange,
  disabled,
  required,
  readOnly,
  name,
  value,
  ...props
}: CheckboxProps) {
  const labelId = useContext(FieldLabelContext);
  const input = useRef<HTMLInputElement>(null);
  return (
    <HeroCheckbox
      {...(props as ComponentProps<typeof HeroCheckbox>)}
      inputRef={input}
      id={props.id ?? (labelId ? `${labelId}-control` : undefined)}
      aria-labelledby={props['aria-labelledby'] ?? (props['aria-label'] ? undefined : labelId)}
      name={name}
      value={String(value ?? 'on')}
      isSelected={checked}
      defaultSelected={defaultChecked}
      isDisabled={disabled}
      isRequired={required}
      isReadOnly={readOnly}
      className={`islune-checkbox ${variant === 'task' ? 'task-check' : ''} ${className}`}
      onChange={(selected) => {
        if (input.current) {
          input.current.checked = selected;
          notifyNativeChange(input.current, onChange);
        }
      }}
    >
      <HeroCheckbox.Content>
        <HeroCheckbox.Control>
          <HeroCheckbox.Indicator />
        </HeroCheckbox.Control>
        {children && <HeroLabel>{children}</HeroLabel>}
      </HeroCheckbox.Content>
    </HeroCheckbox>
  );
}
