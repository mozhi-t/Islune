import { useRef, useState } from 'react';
import {
  ColorArea,
  ColorField,
  ColorPicker,
  ColorSlider,
  ColorSwatch,
  Label,
  ListBox,
  Radio,
  RadioGroup,
  Select,
} from '@heroui/react';
import { Monitor, Moon, Pencil, Sun } from 'lucide-react';
import { Button } from './button';
import { accentPresets, accentSelection, themeMode, type ThemeMode } from './appearance';
import './appearance-controls.css';

const modes = [
  { id: 'light', label: '浅色', Icon: Sun },
  { id: 'dark', label: '深色', Icon: Moon },
  { id: 'system', label: '跟随系统', Icon: Monitor },
] as const;

function themePreview(mode: ThemeMode) {
  return (
    <span className="theme-preview" data-mode={mode} aria-hidden="true">
      {(mode === 'system' ? (['light', 'dark'] as const) : [mode]).map((scheme) => (
        <span className="theme-preview-scene" data-scheme={scheme} key={scheme}>
          <span className="theme-preview-window">
            <span className="theme-preview-page" />
          </span>
        </span>
      ))}
    </span>
  );
}

export function ThemeChoices({
  value,
  onChange,
  disabled,
}: {
  value?: ThemeMode;
  onChange: (value: ThemeMode) => void;
  disabled?: boolean;
}) {
  return (
    <RadioGroup
      className="theme-choices"
      aria-label="界面主题"
      orientation="horizontal"
      value={themeMode(value)}
      isDisabled={disabled}
      onChange={(key) => onChange(themeMode(key))}
    >
      {modes.map(({ id, label, Icon }) => (
        <Radio key={id} value={id} className="theme-choice">
          <Radio.Content>
            {themePreview(id)}
            <span className="theme-choice-caption">
              <Radio.Control>
                <Radio.Indicator />
              </Radio.Control>
              <Label>{label}</Label>
              <Icon size={15} className="theme-choice-icon" aria-hidden="true" />
            </span>
          </Radio.Content>
        </Radio>
      ))}
    </RadioGroup>
  );
}

function accentOption(color: string, label: string) {
  return (
    <span className="theme-accent-option">
      <ColorSwatch color={color} size="xs" className="theme-accent-dot" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function AccentChoice({
  value,
  onChange,
  disabled,
}: {
  value?: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const current = accentSelection(value);
  const selectTrigger = useRef<HTMLButtonElement>(null);
  const [picker, setPicker] = useState<{ open: boolean; placement: 'left' | 'bottom end' }>({
    open: false,
    placement: 'bottom end',
  });
  const [draft, setDraft] = useState(current.color);
  function openPicker() {
    const left = selectTrigger.current?.getBoundingClientRect().left ?? 0;
    setDraft(current.color);
    // The stock 248px panel needs room for its offset and viewport padding.
    setPicker({ open: true, placement: left >= 272 ? 'left' : 'bottom end' });
  }
  function closePicker() {
    setPicker((previous) => ({ ...previous, open: false }));
  }

  return (
    <div className="theme-accent-control">
      <Select
        aria-label="主题色"
        variant="secondary"
        value={current.id}
        isDisabled={disabled}
        onChange={(key) => {
          if (key === 'custom') openPicker();
          else if (typeof key === 'string') onChange(key);
        }}
      >
        <Select.Trigger ref={selectTrigger}>
          <Select.Value>{accentOption(current.color, current.label)}</Select.Value>
          <Select.Indicator />
        </Select.Trigger>
        <Select.Popover>
          <ListBox>
            {accentPresets.map(({ id, label, color }) => (
              <ListBox.Item key={id} id={id} textValue={label}>
                {accentOption(color, label)}
                <ListBox.ItemIndicator />
              </ListBox.Item>
            ))}
            <ListBox.Item id="custom" textValue="自定义颜色">
              {accentOption(current.color, '自定义颜色')}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          </ListBox>
        </Select.Popover>
      </Select>
      {current.id === 'custom' && (
        <Button
          aria-label="编辑自定义颜色"
          aria-haspopup="dialog"
          aria-expanded={picker.open}
          className="theme-accent-edit"
          disabled={disabled}
          onClick={openPicker}
        >
          <Pencil size={16} aria-hidden="true" />
        </Button>
      )}
      <ColorPicker
        className="contents"
        value={draft}
        onChange={(color) => setDraft(color.toString('hex'))}
      >
        <ColorPicker.Popover
          aria-label="自定义主题色"
          className="theme-color-picker"
          placement={picker.placement}
          triggerRef={selectTrigger}
          isOpen={picker.open}
          onOpenChange={(open) => {
            if (!open) closePicker();
          }}
        >
          <ColorArea
            aria-label="饱和度和亮度"
            colorSpace="hsb"
            xChannel="saturation"
            yChannel="brightness"
          >
            <ColorArea.Thumb />
          </ColorArea>
          <ColorSlider aria-label="色相" colorSpace="hsb" channel="hue">
            <ColorSlider.Track>
              <ColorSlider.Thumb />
            </ColorSlider.Track>
          </ColorSlider>
          <ColorField>
            <Label>十六进制颜色</Label>
            <ColorField.Group variant="secondary">
              <ColorField.Prefix>
                <ColorSwatch size="xs" />
              </ColorField.Prefix>
              <ColorField.Input />
            </ColorField.Group>
          </ColorField>
          <div className="flex justify-end gap-2">
            <Button onClick={closePicker}>取消</Button>
            <Button
              variant="primary"
              onClick={() => {
                onChange(draft);
                closePicker();
              }}
            >
              应用颜色
            </Button>
          </div>
        </ColorPicker.Popover>
      </ColorPicker>
    </div>
  );
}
