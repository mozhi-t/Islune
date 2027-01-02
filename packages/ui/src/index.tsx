/// <reference path="./styles.d.ts" />
import { Chip, Input as HeroInput, Surface as HeroSurface } from '@heroui/react';
import { X, Sparkles } from 'lucide-react';
import type { ComponentPropsWithRef, ReactNode } from 'react';
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { dialogRequests } from './dialog-requests';
import { Button, FooterForm, type ButtonProps } from './button';
import { FieldLabelContext, FieldVariantContext } from './field-context';
import { Modal } from './modal';
export { Button, type ButtonProps } from './button';
export { NumberStepper, type NumberStepperProps } from './number-stepper';
export { QRCodeSVG } from 'qrcode.react';
export { IconButton, type IconButtonProps } from './icon-button';
export { AnimatedHeadingText, AnimatedPageHeading, RollingHeading } from './animated-page-heading';
export { useReducedUiMotion } from './reduced-motion';
export { TimePicker, TimeWheel, type TimePickerProps, type TimePickerUnit } from './time-picker';
export { NavigationItem, type NavigationItemProps } from './navigation-item';
export {
  SegmentedControl,
  type SegmentedControlProps,
  type SegmentOption,
} from './segmented-control';
export {
  FloatingMenu,
  FloatingMenuItem,
  FloatingMenuSeparator,
  type FloatingMenuProps,
  type FloatingMenuAnchor,
  type FloatingMenuItemProps,
} from './floating-menu';
export { confirmDialog, type ConfirmDialogOptions } from './dialog-requests';
export { Sheet } from './sheet';
export { AlertDialog, Modal, ResizingModalDialog, ResizingAlertDialog } from './modal';
export {
  Avatar,
  Calendar,
  Breadcrumbs,
  DateField,
  DatePicker,
  TimeField,
  Dropdown,
  Label,
  Description,
  Skeleton,
  Spinner,
  Meter,
  ProgressBar,
  ProgressCircle,
  Typography,
  SearchField,
  Kbd,
  InputOTP,
  REGEXP_ONLY_DIGITS,
  ButtonGroup,
  Table,
  Tabs,
  Tooltip,
  ComboBox,
  ScrollShadow,
  type ScrollShadowVisibility,
  Separator,
  CheckboxGroup,
  RadioGroup,
  Radio,
  NumberField,
  Popover,
  Disclosure,
  ColorPicker,
  ColorArea,
  ColorSlider,
  ColorField,
  ColorSwatch,
  I18nProvider,
  Select as SelectControl,
  ListBox,
  toast,
} from '@heroui/react';
export { parseDate, parseTime } from '@internationalized/date';
export { Switch, Slider, type SliderProps } from './controls';
export { Textarea, Select, Checkbox, type CheckboxProps } from './forms';
export { SettingGroup, SettingRow, Toggle, type SettingGroupProps } from './settings';
export { AccentChoice, ThemeChoices } from './appearance-controls';
export { SettingChildren, type SettingChildrenProps } from './setting-children';
export { WindowTitleBar, type WindowTitleBarProps } from './window-title-bar';
export { Loading, QueryError } from './query-state';
export { animateIsluneStar, IsluneStar, PageLoading, type PageLoadingProps } from './page-loading';
export { PageHeader, type PageHeaderProps } from './page-header';
export { VirtualList, type VirtualListProps } from './virtual-list';
export * from './recipes';
export { ImagePreview, type ImagePreviewProps } from './image-preview';
export { Chart, Progress, type ChartProps, type ProgressProps } from './data-display';
export { uiClassNames, type UiClassName } from './style-catalog';
export { Text, Icon, Card, List, Layout, type LayoutProps } from './declarative-primitives';

const DialogFooterTarget = createContext<HTMLElement | null>(null);
export function Input({
  className = '',
  variant,
  ...props
}: ComponentPropsWithRef<'input'> & { variant?: 'primary' | 'secondary' }) {
  const labelId = useContext(FieldLabelContext);
  const surfaceVariant = useContext(FieldVariantContext);
  return (
    <HeroInput
      {...props}
      variant={variant ?? surfaceVariant}
      id={props.id ?? (labelId ? `${labelId}-control` : undefined)}
      aria-labelledby={props['aria-labelledby'] ?? (props['aria-label'] ? undefined : labelId)}
      data-autofocus={props.autoFocus ? '' : undefined}
      className={`input ${className}`}
    />
  );
}
export function Field({
  id,
  label,
  children,
  hint,
}: {
  id?: string;
  label: string;
  children: ReactNode;
  hint?: string;
}) {
  const labelId = useId();
  return (
    <div id={id} className="field" role="group" aria-labelledby={labelId}>
      <label id={labelId} htmlFor={`${labelId}-control`}>
        {label}
      </label>
      <FieldVariantContext.Provider value="secondary">
        <FieldLabelContext.Provider value={labelId}>{children}</FieldLabelContext.Provider>
      </FieldVariantContext.Provider>
      {hint && <small>{hint}</small>}
    </div>
  );
}
export function Empty({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-orbit" aria-hidden="true">
        <Sparkles size={21} strokeWidth={1.6} />
      </div>
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {action}
    </div>
  );
}
export function Dialog({
  headingActions,
  open,
  onOpenChange,
  title,
  description,
  children,
  size = 'default',
  dismissable = true,
  closeButtonVariant = 'ghost',
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  description?: string;
  children?: ReactNode;
  size?: 'default' | 'compact';
  dismissable?: boolean;
  closeButtonVariant?: ButtonProps['variant'];
  headingActions?: ReactNode;
}) {
  const [footerTarget, setFooterTarget] = useState<HTMLDivElement | null>(null);
  const descriptionId = useId();
  return (
    <FieldVariantContext.Provider value="secondary">
      <Modal.Backdrop
        isOpen={open}
        onOpenChange={onOpenChange}
        className="islune-dialog-backdrop"
        isDismissable={dismissable}
        isKeyboardDismissDisabled={!dismissable}
      >
        <Modal.Container
          placement="center"
          size={size === 'compact' ? 'sm' : 'md'}
          scroll="inside"
          className="islune-dialog-container"
        >
          <Modal.Dialog
            className={`dialog-content dialog-${size}`}
            aria-describedby={description ? descriptionId : undefined}
          >
            <Modal.Header className="dialog-header">
              <div className="dialog-heading">
                <Modal.Heading>{title}</Modal.Heading>
                {headingActions}
                <Button
                  variant={closeButtonVariant}
                  className="dialog-close"
                  aria-label="关闭"
                  disabled={!dismissable}
                  onClick={() => onOpenChange(false)}
                >
                  <X size={18} />
                </Button>
              </div>
              {description && (
                <p id={descriptionId} className="dialog-description">
                  {description}
                </p>
              )}
            </Modal.Header>
            <DialogFooterTarget.Provider value={footerTarget}>
              {children && <Modal.Body className="dialog-body">{children}</Modal.Body>}
            </DialogFooterTarget.Provider>
            <div className="dialog-footer-slot" ref={setFooterTarget} />
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </FieldVariantContext.Provider>
  );
}

/** Keep actions visible while the body scrolls, including actions belonging to a form. */
export function DialogFooter({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  const target = useContext(DialogFooterTarget);
  const marker = useRef<HTMLSpanElement>(null);
  const generatedId = useId();
  const [formId, setFormId] = useState<string>();
  useLayoutEffect(() => {
    const form = marker.current?.closest('form');
    if (!form) return;
    if (!form.id) form.id = `dialog-form-${generatedId}`;
    setFormId(form.id);
  }, [generatedId]);
  const footer = (
    <FooterForm.Provider value={formId}>
      <div className={`dialog-footer ${className}`}>{children}</div>
    </FooterForm.Provider>
  );
  return (
    <>
      <span ref={marker} hidden aria-hidden="true" />
      {target ? createPortal(footer, target) : null}
    </>
  );
}

export function DialogHost() {
  const request = useSyncExternalStore(
    dialogRequests.subscribe,
    dialogRequests.current,
    () => null,
  );
  const lastRequest = useRef(request);
  if (request) lastRequest.current = request;
  useEffect(() => () => dialogRequests.cancelAll(), []);
  const shown = request ?? lastRequest.current;
  if (!shown) return null;
  const settle = (accepted: boolean) => dialogRequests.settle(shown.id, accepted);
  return (
    <Dialog
      key={shown.id}
      open={!!request}
      onOpenChange={(open) => {
        if (!open) settle(false);
      }}
      size="compact"
      title={shown.title}
      description={shown.description}
    >
      {!!shown.items?.length && (
        <ul className="confirm-dialog-list">
          {shown.items.map((item, index) => (
            <li key={`${index}:${item}`}>{item}</li>
          ))}
        </ul>
      )}
      <DialogFooter className="confirm-dialog-actions">
        <Button autoFocus onClick={() => settle(false)}>
          {shown.cancelLabel ?? '取消'}
        </Button>
        <Button variant={shown.variant ?? 'primary'} onClick={() => settle(true)}>
          {shown.confirmLabel ?? '确认'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
export function Surface({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <HeroSurface className={`ui-surface ${className}`}>
      <FieldVariantContext.Provider value="secondary">{children}</FieldVariantContext.Provider>
    </HeroSurface>
  );
}
export function ActionGroup({ children }: { children: ReactNode }) {
  return <div className="action-group">{children}</div>;
}
export function ActionButton({
  children,
  onClick,
  label,
  disabled,
}: {
  children: ReactNode;
  onClick?: () => void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <Button aria-label={label} className="action-button" onClick={onClick} disabled={disabled}>
      <span className="action-button-content">{children}</span>
    </Button>
  );
}
export function Badge({ children, color = 'blue' }: { children: ReactNode; color?: string }) {
  return (
    <Chip
      size="sm"
      variant="soft"
      color={
        color === 'green'
          ? 'success'
          : color === 'orange'
            ? 'warning'
            : color === 'gray'
              ? 'default'
              : 'accent'
      }
      className={`badge-${color}`}
    >
      {children}
    </Chip>
  );
}

export { ToastProvider } from './toast';
