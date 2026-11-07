import { Component, createRef, type CSSProperties, type ReactNode } from 'react';

type RowPosition = { node: HTMLElement; bounds: DOMRect };
type RowMotionProps = {
  as?: 'ul' | 'div';
  className: string;
  style?: CSSProperties;
  change: unknown;
  enabled: boolean;
  disclosure?: boolean;
  children: ReactNode;
};

export function visibleNoteRows(list: HTMLElement, viewport: DOMRect) {
  const rows = new Map<string, RowPosition>();
  if (!viewport.height) return rows;
  const children = list.children;
  // Rows are in reading order. Find the viewport without measuring the whole library.
  let start = 0;
  let end = children.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (children[middle].getBoundingClientRect().bottom <= viewport.top) start = middle + 1;
    else end = middle;
  }
  for (let index = start; index < children.length; index++) {
    const node = children[index] as HTMLElement;
    const bounds = node.getBoundingClientRect();
    if (bounds.top >= viewport.bottom) break;
    if (node.dataset.motionRow) rows.set(node.dataset.motionRow, { node, bounds });
  }
  return rows;
}

type RowSnapshot = { viewport: HTMLElement; rows: Map<string, RowPosition> };

export class NoteRowMotion extends Component<RowMotionProps, object, RowSnapshot | null> {
  private list = createRef<HTMLElement>();
  private animations = new Set<Animation>();
  private removeExitLayer?: () => void;

  getSnapshotBeforeUpdate(previous: RowMotionProps): RowSnapshot | null {
    const list = this.list.current;
    if (!list || !this.props.enabled || previous.change === this.props.change) return null;
    const viewport = list.closest<HTMLElement>('.notes-main, .notes-tree, .notes-outline');
    return viewport
      ? { viewport, rows: visibleNoteRows(list, viewport.getBoundingClientRect()) }
      : null;
  }

  componentDidUpdate(_previous: RowMotionProps, _state: object, before: RowSnapshot | null) {
    if (!this.props.enabled || before) this.stop();
    const list = this.list.current;
    if (!list || !before) return;
    const viewport = before.viewport.getBoundingClientRect();
    const after = visibleNoteRows(list, viewport);
    const easing = getComputedStyle(list).getPropertyValue('--ease-out').trim();
    for (const [key, { node, bounds }] of after) {
      const previous = before.rows.get(key);
      if (previous) {
        const offset = previous.bounds.top - bounds.top;
        if (Math.abs(offset) >= 0.5)
          this.play(
            node,
            [{ transform: `translateY(${offset}px)` }, { transform: 'none' }],
            easing,
          );
      } else if (this.props.disclosure) {
        this.play(
          node,
          [
            { transform: 'translateY(-8px)', opacity: 0 },
            { transform: 'none', opacity: 1 },
          ],
          easing,
        );
      }
    }

    if (!this.props.disclosure) return;
    const removed = [...before.rows.values()].filter(({ node }) => !node.isConnected);
    if (!removed.length) return;
    const layer = document.createElement('div');
    layer.inert = true;
    Object.assign(layer.style, {
      position: 'fixed',
      top: `${viewport.top}px`,
      left: `${viewport.left}px`,
      width: `${viewport.width}px`,
      height: `${viewport.height}px`,
      overflow: 'clip',
      pointerEvents: 'none',
      font: getComputedStyle(list).font,
      zIndex: '4',
    });
    document.body.append(layer);
    const exits = removed.map(({ node, bounds }) => {
      const clone = node.cloneNode(true) as HTMLElement;
      clone.removeAttribute('data-motion-row');
      clone.removeAttribute('data-outline-entry');
      clone
        .querySelectorAll('[id], [data-tree-key], [data-outline-id], [data-outline-toggle]')
        .forEach((element) => {
          for (const attribute of ['id', 'data-tree-key', 'data-outline-id', 'data-outline-toggle'])
            element.removeAttribute(attribute);
        });
      Object.assign(clone.style, {
        position: 'absolute',
        top: `${bounds.top - viewport.top}px`,
        left: `${bounds.left - viewport.left}px`,
        width: `${bounds.width}px`,
        height: `${bounds.height}px`,
      });
      layer.append(clone);
      return this.play(
        clone,
        [
          { transform: 'none', opacity: 1 },
          { transform: 'translateY(-8px)', opacity: 0 },
        ],
        easing,
        140,
      );
    });
    const remove = () => {
      layer.remove();
      before.viewport.removeEventListener('scroll', remove);
      if (this.removeExitLayer === remove) this.removeExitLayer = undefined;
    };
    this.removeExitLayer = remove;
    before.viewport.addEventListener('scroll', remove, { passive: true });
    void Promise.allSettled(exits.map((animation) => animation.finished)).then(remove);
  }

  componentWillUnmount() {
    this.stop();
  }

  private play(node: HTMLElement, frames: Keyframe[], easing: string, duration = 200) {
    const animation = node.animate(frames, { duration, easing: easing || 'ease-out' });
    this.animations.add(animation);
    const clear = () => this.animations.delete(animation);
    void animation.finished.then(clear, clear);
    return animation;
  }

  private stop() {
    this.animations.forEach((animation) => animation.cancel());
    this.animations.clear();
    this.removeExitLayer?.();
  }

  render() {
    const { as: Element = 'div', className, style, children } = this.props;
    return (
      <Element
        className={className}
        style={style}
        ref={(node: HTMLElement | null) => {
          this.list.current = node;
        }}
      >
        {children}
      </Element>
    );
  }
}
