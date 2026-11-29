import { Sheet as HeroSheet } from '@heroui/react';
import { createContext, useState, type ReactNode } from 'react';
import { FieldVariantContext } from './field-context';

export const SheetDialogContext = createContext<HTMLElement | null>(null);

export function Sheet({
  open,
  onOpenChange,
  title,
  children,
  footer,
  compact = false,
  dismissable = true,
  placement = 'bottom',
  className,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  compact?: boolean;
  dismissable?: boolean;
  placement?: 'bottom' | 'right';
  className?: string;
}) {
  const side = placement === 'right';
  const [dialog, setDialog] = useState<HTMLElement | null>(null);
  return (
    <FieldVariantContext.Provider value="secondary">
      <HeroSheet
        isOpen={open}
        onOpenChange={onOpenChange}
        placement={placement}
        isDismissable={dismissable}
      >
        <HeroSheet.Backdrop className="islune-sheet-backdrop">
          <HeroSheet.Content
            className={`islune-sheet-content${side ? ' islune-sheet-side' : compact ? ' islune-sheet-compact' : ''}${className ? ` ${className}` : ''}`}
          >
            <HeroSheet.Dialog ref={setDialog} className="islune-sheet-dialog">
              {!side && <HeroSheet.Handle />}
              <HeroSheet.Header className="islune-sheet-header">
                <HeroSheet.Heading>{title}</HeroSheet.Heading>
                <HeroSheet.CloseTrigger aria-label="关闭面板" autoFocus isDisabled={!dismissable} />
              </HeroSheet.Header>
              <SheetDialogContext.Provider value={dialog}>
                <HeroSheet.Body className="islune-sheet-body">{children}</HeroSheet.Body>
                {footer && (
                  <HeroSheet.Footer className="islune-sheet-footer">{footer}</HeroSheet.Footer>
                )}
              </SheetDialogContext.Provider>
            </HeroSheet.Dialog>
          </HeroSheet.Content>
        </HeroSheet.Backdrop>
      </HeroSheet>
    </FieldVariantContext.Provider>
  );
}
