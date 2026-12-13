import type { ImgHTMLAttributes } from 'react';
import { ImageOff, LoaderCircle } from 'lucide-react';
import { Button } from './button';

export interface ImagePreviewProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, 'loading'> {
  loading?: boolean;
  error?: string;
  onRetry?: () => unknown;
}

/** Image status presentation; callers provide URLs and load their own resources. */
export function ImagePreview({
  loading,
  error,
  onRetry,
  src,
  alt = '',
  ...props
}: ImagePreviewProps) {
  error ||= !loading && !src ? '图片引用无效' : '';
  const statusStyle = {
    minHeight: 90,
    display: 'flex',
    gap: 8,
    alignItems: 'center',
    justifyContent: 'center',
    color: 'var(--muted)',
    fontSize: 12,
  };
  if (loading)
    return (
      <div role="status" style={statusStyle}>
        <LoaderCircle size={17} className="spin" /> 正在读取本地图片…
      </div>
    );
  if (error)
    return (
      <div role="alert" style={{ ...statusStyle, padding: 12, background: 'var(--background)' }}>
        <ImageOff size={18} />
        <span>{error}</span>
        {onRetry && (
          <Button
            variant="ghost"
            onClick={() => {
              void onRetry();
            }}
          >
            重试
          </Button>
        )}
      </div>
    );
  return (
    <img
      {...props}
      src={src}
      alt={alt}
      draggable={false}
      style={{
        display: 'block',
        maxWidth: '100%',
        height: 'auto',
        borderRadius: 'var(--radius)',
        ...props.style,
      }}
    />
  );
}
