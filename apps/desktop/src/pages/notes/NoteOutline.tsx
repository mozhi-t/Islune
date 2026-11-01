import { Button } from '@islune/ui';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { noteOutline } from './note-outline';
import type { NoteDocument } from './note-format';

export function NoteOutline({
  document,
  documentId,
  reduced,
}: {
  document: NoteDocument | null;
  documentId?: string;
  reduced: boolean;
}) {
  const entries = useMemo(() => noteOutline(document), [document]);
  const host = useRef<HTMLElement>(null);
  const [active, setActive] = useState<string | null>(null);
  const requested = useRef<string | null>(null);
  const activeEntry = entries.find((entry) => entry.id === active);
  const path = new Set([...(activeEntry?.ancestors ?? []), active]);
  useEffect(() => {
    const workspace = host.current?.closest('.notes-workspace');
    const scroller = workspace?.querySelector<HTMLElement>('.notes-main');
    if (!workspace || !scroller) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      let current = entries[0]?.id ?? null;
      const edge = scroller.getBoundingClientRect().top + 80;
      for (const entry of entries) {
        const heading = workspace.querySelector<HTMLElement>(
          `.notes-editor .tiptap [data-block-id="${CSS.escape(entry.id)}"]`,
        );
        if (!heading) continue;
        if (heading.getBoundingClientRect().top > edge) break;
        current = entry.id;
      }
      if (
        scroller.scrollTop > 0 &&
        scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2
      )
        current = requested.current ?? entries.at(-1)?.id ?? current;
      setActive(current);
    };
    const update = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    const resize = new ResizeObserver(update);
    const clearRequest = () => {
      requested.current = null;
    };
    const scrollEnd = () => {
      read();
      clearRequest();
    };
    const scrollKeys = (event: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key))
        clearRequest();
    };
    resize.observe(scroller);
    read();
    scroller.addEventListener('scroll', update, { passive: true });
    scroller.addEventListener('scrollend', scrollEnd);
    scroller.addEventListener('wheel', clearRequest, { passive: true });
    scroller.addEventListener('pointerdown', clearRequest, { passive: true });
    scroller.addEventListener('keydown', scrollKeys);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      scroller.removeEventListener('scroll', update);
      scroller.removeEventListener('scrollend', scrollEnd);
      scroller.removeEventListener('wheel', clearRequest);
      scroller.removeEventListener('pointerdown', clearRequest);
      scroller.removeEventListener('keydown', scrollKeys);
    };
  }, [documentId, entries]);
  return (
    <nav ref={host} className="notes-outline" aria-label="笔记大纲">
      {entries.length ? (
        entries.map((entry, index) => {
          const next = entries[index + 1];
          const depth = entry.ancestors.length;
          return (
            <Button
              variant="ghost"
              type="button"
              key={entry.id}
              className="notes-outline-row"
              aria-current={entry.id === active ? 'location' : undefined}
              title={entry.title}
              style={{ '--outline-depth': depth } as CSSProperties}
              onClick={() => {
                const target = host.current
                  ?.closest('.notes-workspace')
                  ?.querySelector<HTMLElement>(
                    `.notes-editor .tiptap [data-block-id="${CSS.escape(entry.id)}"]`,
                  );
                if (!target) return;
                requested.current = entry.id;
                const scroller = target.closest<HTMLElement>('.notes-main');
                if (scroller)
                  scroller.scrollTo({
                    top:
                      scroller.scrollTop +
                      target.getBoundingClientRect().top -
                      scroller.getBoundingClientRect().top -
                      72,
                    behavior: reduced ? 'instant' : 'smooth',
                  });
                setActive(entry.id);
              }}
            >
              {entry.ancestors.map((ancestor, level) => (
                <span
                  key={ancestor}
                  className="notes-outline-rail"
                  aria-hidden="true"
                  data-active={path.has(ancestor)}
                  style={{
                    left: 13 + level * 18,
                    bottom: next?.ancestors.includes(ancestor) ? 0 : '50%',
                  }}
                />
              ))}
              {depth > 0 && (
                <span
                  className="notes-outline-branch"
                  aria-hidden="true"
                  style={{ left: 13 + (depth - 1) * 18 }}
                />
              )}
              {next?.ancestors.includes(entry.id) && (
                <span
                  className="notes-outline-rail notes-outline-stem"
                  aria-hidden="true"
                  data-active={path.has(entry.id)}
                  style={{ left: 13 + depth * 18 }}
                />
              )}
              <span
                className="notes-outline-dot"
                aria-hidden="true"
                data-root={depth === 0}
                data-active={path.has(entry.id)}
              />
              <span className="notes-outline-text">{entry.title}</span>
            </Button>
          );
        })
      ) : (
        <p className="notes-sidebar-empty">
          {documentId ? '为段落设置标题后，将在这里显示大纲' : '打开笔记后查看大纲'}
        </p>
      )}
    </nav>
  );
}
