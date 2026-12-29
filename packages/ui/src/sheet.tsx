import { Sheet as HeroSheet } from '@heroui/react';
import { X } from 'lucide-react';
import { createContext, useState, type ReactNode } from 'react';
import { Button, type ButtonProps } from './button';
import { FieldVariantContext } from './field-context';

export const SheetPopoverContext = createContext<HTMLElement | null>(null);

export function Sheet({
  open,
  onOpenChange,
  onAnimationEnd,
  title,
  children,
  footer,
  compact = false,
  dismissable = true,
  placement = 'bottom',
  closeButtonVariant = 'ghost',
  className,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAnimationEnd?: (open: boolean) => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  compact?: boolean;
  dismissable?: boolean;
  placement?: 'bottom' | 'right';
  closeButtonVariant?: ButtonProps['variant'];
  className?: string;
}) {
  const side = placement === 'right';
  const [popoverContainer, setPopoverContainer] = useState<HTMLElement | null>(null);
  return (
    <FieldVariantContext.Provider value="secondary">
      <HeroSheet
        isOpen={open}
        onOpenChange={onOpenChange}
        onAnimationEnd={onAnimationEnd}
        placement={placement}
        isDismissable={dismissable}
      >
        <HeroSheet.Backdrop className="islune-sheet-backdrop">
          <HeroSheet.Content
            className={`islune-sheet-content${side ? ' islune-sheet-side' : compact ? ' islune-sheet-compact' : ''}${className ? ` ${className}` : ''}`}
          >
            <HeroSheet.Dialog className="islune-sheet-dialog">
              {!side && <HeroSheet.Handle />}
              <HeroSheet.Header className="islune-sheet-header">
                <HeroSheet.Heading>{title}</HeroSheet.Heading>
                <HeroSheet.Close>
                  <Button
                    variant={closeButtonVariant}
                    aria-label="关闭面板"
                    isIconOnly
                    autoFocus
                    disabled={!dismissable}
                  >
                    <X size={16} aria-hidden="true" />
                  </Button>
                </HeroSheet.Close>
              </HeroSheet.Header>
              <SheetPopoverContext.Provider value={popoverContainer}>
                <HeroSheet.Body className="islune-sheet-body">{children}</HeroSheet.Body>
                {footer && (
                  <HeroSheet.Footer className="islune-sheet-footer">{footer}</HeroSheet.Footer>
                )}
              </SheetPopoverContext.Provider>
              <div ref={setPopoverContainer} data-slot="sheet-popovers" />
            </HeroSheet.Dialog>
          </HeroSheet.Content>
        </HeroSheet.Backdrop>
      </HeroSheet>
    </FieldVariantContext.Provider>
  );
}
