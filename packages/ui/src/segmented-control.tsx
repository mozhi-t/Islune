import { Tabs } from '@heroui/react';
import type { ReactNode } from 'react';

export interface SegmentOption {
  value: string;
  label: string;
  icon?: ReactNode;
  panelId?: string;
}
export interface SegmentedControlProps {
  label: string;
  value: string;
  options: readonly SegmentOption[];
  onValueChange: (value: string) => void;
  className?: string;
}

/** Selection and keyboard handling belong to HeroUI. */
export function SegmentedControl({
  label,
  value,
  options,
  onValueChange,
  className = '',
}: SegmentedControlProps) {
  return (
    <Tabs
      selectedKey={value}
      onSelectionChange={(key) => onValueChange(String(key))}
      className={`islune-tabs ${className}`}
    >
      <Tabs.ListContainer>
        <Tabs.List aria-label={label}>
          {options.map((option) => (
            <Tabs.Tab key={option.value} id={option.value} aria-controls={option.panelId}>
              {option.icon}
              {option.label}
              <Tabs.Indicator />
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </Tabs.ListContainer>
    </Tabs>
  );
}
