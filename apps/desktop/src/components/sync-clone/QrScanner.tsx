import { useEffect, useRef, useState } from 'react';
import { Button, Input } from '@islune/ui';
import { Camera, ImagePlus } from 'lucide-react';
import { isCloneLink } from './protocol';

async function decode(image: CanvasImageSource, width: number, height: number) {
  if (!width || !height) return '';
  const ratio = Math.min(1, 1440 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error();
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { default: jsQR } = await import('jsqr');
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return (
    jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: 'dontInvert' })?.data ?? ''
  );
}

export function QrScanner({
  onLink,
  disabled,
}: {
  onLink: (link: string) => void;
  disabled: boolean;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [camera, setCamera] = useState(false);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const callback = useRef(onLink);
  callback.current = onLink;

  function accept(value: string) {
    if (isCloneLink(value)) {
      setCamera(false);
      setError('');
      callback.current(value);
    } else {
      setError('没有识别到 Islune 同步链接，请使用源设备生成的完整二维码。');
    }
  }

  useEffect(() => {
    if (!camera || disabled) return;
    let active = true;
    let stream: MediaStream | undefined;
    let timer: number;
    const element = video.current;
    async function frame() {
      if (!active || !element) return;
      try {
        const found = await decode(element, element.videoWidth, element.videoHeight);
        if (!active) return;
        if (found) accept(found);
        if (isCloneLink(found)) return;
      } catch {
        if (!active) return;
        setCamera(false);
        setError('读取画面失败，请改用二维码图片或粘贴同步链接。');
        return;
      }
      timer = window.setTimeout(() => void frame(), 350);
    }
    async function start() {
      if (!element) return;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
        });
        if (!active) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        element.srcObject = stream;
        await element.play();
        void frame();
      } catch {
        if (!active) return;
        setCamera(false);
        setError('无法使用摄像头，请检查相机权限，或选择二维码图片。');
      }
    }
    void start();
    return () => {
      active = false;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
      if (element) element.srcObject = null;
    };
  }, [camera, disabled]);

  async function scanImage(file?: File) {
    if (!file || reading || disabled) return;
    setCamera(false);
    setReading(true);
    setError('');
    try {
      if (
        file.size > 12 * 1024 * 1024 ||
        !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)
      )
        throw new Error();
      const bitmap = await createImageBitmap(file);
      try {
        accept(await decode(bitmap, bitmap.width, bitmap.height));
      } finally {
        bitmap.close();
      }
    } catch {
      setError('无法读取图片，请选择 12 MB 以内的 PNG、JPEG 或 WebP 图片。');
    } finally {
      setReading(false);
    }
  }

  return (
    <>
      {camera && (
        <video className="clone-camera" ref={video} aria-label="扫描同步二维码" playsInline muted />
      )}
      <div className="clone-scan-actions">
        <Button
          variant="outline"
          disabled={disabled || reading}
          onClick={() => {
            setError('');
            setCamera(!camera);
          }}
        >
          <Camera size={16} aria-hidden />
          {camera ? '停止扫描' : '扫描二维码'}
        </Button>
        <Button
          variant="outline"
          busy={reading}
          disabled={disabled}
          onClick={() => input.current?.click()}
        >
          <ImagePlus size={16} aria-hidden />
          选择二维码图片
        </Button>
        <Input
          type="file"
          hidden
          accept="image/jpeg,image/png,image/webp"
          aria-label="二维码图片"
          ref={input}
          disabled={disabled}
          onChange={(event) => {
            void scanImage(event.currentTarget.files?.[0]);
            event.currentTarget.value = '';
          }}
        />
      </div>
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
    </>
  );
}
