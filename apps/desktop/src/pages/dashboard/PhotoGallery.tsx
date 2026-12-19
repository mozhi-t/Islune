import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ImageOff } from 'lucide-react';
import { Button } from '@islune/ui';
import { call } from '../../services/core';
import type { PhotoRef, photoOptions } from './photos';

export function PhotoImage({ photo }: { photo: PhotoRef }) {
  const id = 'id' in photo ? photo.id : undefined;
  const query = useQuery({
    queryKey: ['dashboard', 'image', id],
    queryFn: () => call<{ dataUrl: string }>('dashboard_image', { id }),
    enabled: !!id,
    staleTime: Infinity,
    retry: false,
  });
  const src = 'src' in photo ? photo.src : query.data?.dataUrl;
  if (!src || !/^data:image\/(webp|jpeg|png);base64,/.test(src))
    return (
      <span className="photo-missing" aria-busy={query.isLoading}>
        {query.isFetching ? '…' : <ImageOff aria-label="图片暂不可用" />}
      </span>
    );
  return <img className="tile-image" src={src} alt="主页图片" draggable={false} />;
}

type GalleryProps = ReturnType<typeof photoOptions> & { images: PhotoRef[] };

export function PhotoGallery({ images, mode, fit }: GalleryProps) {
  if (mode === 'swipe' && images.length > 1) return <SwipePhotos images={images} />;
  return (
    <div className="photo-collage" data-count={images.length} data-fit={fit}>
      {images.map((photo, i) => (
        <PhotoImage key={i} photo={photo} />
      ))}
    </div>
  );
}

function SwipePhotos({ images }: { images: PhotoRef[] }) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; start: number; offset: number; width: number } | null>(
    null,
  );
  const [page, setPage] = useState(0);
  const [navigating, setNavigating] = useState(false);
  const hideTimer = useRef<number | undefined>(undefined);
  useLayoutEffect(() => () => window.clearTimeout(hideTimer.current), []);

  const last = images.length - 1;
  const current = Math.min(page, last);

  function snapTo(next: number) {
    drag.current = null;
    const node = track.current!;
    delete node.dataset.dragging;
    node.style.transform = 'translate3d(' + -100 * next + '%,0,0)';
    setPage(next);
  }
  function slideTo(index: number) {
    const next = Math.max(0, Math.min(last, index));
    window.clearTimeout(hideTimer.current);
    setNavigating(true);
    hideTimer.current = window.setTimeout(() => setNavigating(false), 900);
    snapTo(next);
  }
  useLayoutEffect(() => {
    snapTo(current);
  }, [current, images.length]);

  function start(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary || drag.current) return;
    const node = e.currentTarget;
    // Start at the visible offset even when a previous snap is still moving.
    const offset = new DOMMatrixReadOnly(getComputedStyle(node).transform).m41;
    drag.current = {
      pointer: e.pointerId,
      start: e.clientX,
      width: node.getBoundingClientRect().width,
      offset,
    };
    window.clearTimeout(hideTimer.current);
    setNavigating(true);
    node.setPointerCapture(e.pointerId);
    node.dataset.dragging = 'true';
    node.style.transform = 'translate3d(' + offset + 'px,0,0)';
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const gesture = drag.current;
    if (!gesture || gesture.pointer !== e.pointerId) return;
    // Let the image resist the initial pull, then follow more closely on longer swipes.
    const dx = e.clientX - gesture.start;
    const distance = dx * (1 - 0.24 / (1 + (4 * Math.abs(dx)) / gesture.width));
    const offset = Math.min(0, Math.max(-last * gesture.width, gesture.offset + distance));
    e.currentTarget.style.transform = 'translate3d(' + offset + 'px,0,0)';
  }
  function finish(e: PointerEvent<HTMLDivElement>) {
    const gesture = drag.current;
    if (!gesture || gesture.pointer !== e.pointerId) return;
    const dx = gesture.start - e.clientX;
    const step = Math.abs(dx) > Math.min(gesture.width * 0.2, 56) ? Math.sign(dx) : 0;
    slideTo(current + step);
  }
  return (
    <div
      className="photo-swipe"
      role="group"
      aria-label="拖动切换图片"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        slideTo(current + (e.key === 'ArrowLeft' ? -1 : 1));
      }}
    >
      <div
        ref={track}
        className="photo-track"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={() => slideTo(current)}
        onLostPointerCapture={() => {
          if (drag.current) slideTo(current);
        }}
      >
        {images.map((photo, i) => (
          <div className="photo-slide" key={i} aria-hidden={i !== current}>
            <PhotoImage photo={photo} />
          </div>
        ))}
      </div>
      <div className="photo-dots" data-visible={navigating}>
        {images.map((_, i) => (
          <Button
            key={i}
            variant="ghost"
            isIconOnly
            aria-label={'显示第 ' + (i + 1) + ' 张图片'}
            aria-current={i === current ? 'true' : undefined}
            onClick={() => slideTo(i)}
          >
            <span />
          </Button>
        ))}
      </div>
    </div>
  );
}
