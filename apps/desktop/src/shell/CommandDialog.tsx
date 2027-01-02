import { Button, Kbd, Modal, SearchField } from '@islune/ui';
import { X, type LucideIcon } from 'lucide-react';
import type { KeyboardEvent, ReactNode } from 'react';

export function CommandGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="command-group" aria-label={title}>
      <h3 className="command-section-title">{title}</h3>
      {children}
    </section>
  );
}

export function CommandRow({
  icon: Icon,
  title,
  description,
  shortcut,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  shortcut?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button variant="ghost" className="command-result" disabled={disabled} onClick={onClick}>
      <Icon size={16} aria-hidden="true" />
      <span className="command-result-copy">
        {title}
        {description && <small>{description}</small>}
      </span>
      {shortcut && (
        <Kbd className="command-result-shortcut">
          <Kbd.Content>{shortcut}</Kbd.Content>
        </Kbd>
      )}
    </Button>
  );
}

export function CommandDialog({
  open,
  onOpenChange,
  search,
  onSearchChange,
  maxLength = 170,
  autoFocusSearch = true,
  busy,
  practice = false,
  children,
  footer,
}: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  search: string;
  onSearchChange: (value: string) => void;
  maxLength?: number;
  autoFocusSearch?: boolean;
  busy: boolean;
  practice?: boolean;
  children: ReactNode;
  footer?: ReactNode;
}) {
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (practice || event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter'].includes(event.key)) return;
    const items = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
        'button.command-result:not(:disabled)',
      ),
    ];
    if (!items.length) return;
    const current = items.indexOf(event.target as HTMLButtonElement);
    const inSearch = event.target instanceof HTMLInputElement;
    if (event.key === 'Enter') {
      if (inSearch) {
        event.preventDefault();
        items[0].click();
      }
      return;
    }
    if (inSearch ? event.key === 'Home' || event.key === 'End' : current < 0) return;
    event.preventDefault();
    const index =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : current < 0
            ? event.key === 'ArrowDown'
              ? 0
              : items.length - 1
            : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[index].focus();
  }
  return (
    <Modal.Backdrop
      isOpen={open}
      onOpenChange={onOpenChange}
      className="islune-dialog-backdrop"
      isDismissable
    >
      <Modal.Container placement="center" scroll="inside" className="islune-dialog-container">
        <Modal.Dialog className="dialog-content command-palette">
          <div className="command-content" onKeyDown={keyboard}>
            <Modal.Header className="command-header">
              <div className="dialog-heading">
                <Modal.Heading>搜索与命令</Modal.Heading>
                <Button
                  variant="ghost"
                  className="dialog-close"
                  aria-label="关闭"
                  onClick={() => onOpenChange(false)}
                >
                  <X size={16} />
                </Button>
              </div>
              <SearchField
                aria-label="搜索内容与命令"
                autoFocus={autoFocusSearch}
                value={search}
                onChange={onSearchChange}
              >
                <SearchField.Group>
                  <SearchField.SearchIcon />
                  <SearchField.Input
                    maxLength={maxLength}
                    placeholder="输入命令或搜索内容…"
                    onKeyDownCapture={(event) => {
                      if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
                      event.preventDefault();
                      event.stopPropagation();
                      onOpenChange(false);
                    }}
                  />
                  <SearchField.ClearButton aria-label="清空搜索" />
                </SearchField.Group>
              </SearchField>
            </Modal.Header>
            <Modal.Body className="command-results" aria-busy={!!busy} inert={practice}>
              {children}
            </Modal.Body>
            {footer}
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
