import { Copy, Minus, Square, X } from 'lucide-react';
import { Button } from './button';

export interface WindowTitleBarProps {
  title: string;
  maximized?: boolean;
  focused?: boolean;
  draggable?: boolean;
  onMinimize?: () => void;
  onToggleMaximize?: () => void;
  onClose?: () => void;
}

/** Window presentation is shared; each host supplies its own window actions. */
export function WindowTitleBar({
  title,
  maximized = false,
  focused = true,
  draggable = false,
  onMinimize,
  onToggleMaximize,
  onClose,
}: WindowTitleBarProps) {
  return (
    <header className="window-titlebar" aria-label="窗口标题栏" data-window-focused={focused}>
      <div className="window-drag-region" data-tauri-drag-region={draggable ? '' : undefined}>
        <span className="window-title" data-tauri-drag-region={draggable ? '' : undefined}>
          {title}
        </span>
      </div>
      <div className="window-controls" role="group" aria-label="窗口控制">
        <Button
          variant="ghost"
          className="window-control"
          type="button"
          aria-label="最小化窗口"
          title="最小化"
          disabled={!onMinimize}
          onClick={onMinimize}
        >
          <Minus size={14} strokeWidth={1.4} aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          className="window-control"
          type="button"
          aria-label={maximized ? '还原窗口' : '最大化窗口'}
          title={maximized ? '还原' : '最大化'}
          disabled={!onToggleMaximize}
          onClick={onToggleMaximize}
        >
          {maximized ? (
            <Copy size={12} strokeWidth={1.4} aria-hidden="true" />
          ) : (
            <Square size={12} strokeWidth={1.4} aria-hidden="true" />
          )}
        </Button>
        <Button
          variant="ghost"
          className="window-control window-control-close"
          type="button"
          aria-label="关闭窗口"
          title="关闭"
          disabled={!onClose}
          onClick={onClose}
        >
          <X size={16} strokeWidth={1.4} aria-hidden="true" />
        </Button>
      </div>
    </header>
  );
}
