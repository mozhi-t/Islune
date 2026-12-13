import { Component, createRef } from 'react';
import { useReducedUiMotion } from './reduced-motion';

const words = new Intl.Segmenter('zh-CN', { granularity: 'word' });
type TitlePart = { previous: string; current: string };

function titleParts(previous: string, current: string) {
  const before = [...words.segment(previous)];
  const after = [...words.segment(current)];
  const shared = Array.from({ length: before.length + 1 }, () =>
    Array<number>(after.length + 1).fill(0),
  );
  const sameWord = (i: number, j: number) =>
    before[i].isWordLike && before[i].segment === after[j].segment;

  // Keep whole words in reading order, even when several separate parts of the title match.
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      shared[i][j] = sameWord(i, j)
        ? 1 + shared[i + 1][j + 1]
        : Math.max(shared[i + 1][j], shared[i][j + 1]);
    }
  }

  const parts: TitlePart[] = [];
  let oldStart = 0;
  let newStart = 0;
  function appendChange(oldEnd: number, newEnd: number) {
    if (oldStart !== oldEnd || newStart !== newEnd) {
      parts.push({
        previous: previous.slice(oldStart, oldEnd),
        current: current.slice(newStart, newEnd),
      });
    }
  }

  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length && shared[i][j] > 0) {
    if (sameWord(i, j)) {
      const word = before[i].segment;
      appendChange(before[i].index, after[j].index);
      parts.push({ previous: word, current: word });
      oldStart = before[i].index + word.length;
      newStart = after[j].index + word.length;
      i++;
      j++;
    } else if (shared[i + 1][j] >= shared[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  appendChange(previous.length, current.length);
  return parts;
}

function sharedPositions(heading: HTMLElement, parts: TitlePart[], side: keyof TitlePart) {
  const text = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT, (node) =>
    node.parentElement?.closest('.animated-title-outgoing')
      ? NodeFilter.FILTER_REJECT
      : NodeFilter.FILTER_ACCEPT,
  );
  const range = document.createRange();
  let node = text.nextNode() as Text | null;
  let nodeStart = 0;
  let offset = 0;

  return parts.flatMap((part) => {
    const start = offset;
    offset += part[side].length;
    if (part.previous !== part.current) return [];
    while (node && start >= nodeStart + node.length) {
      nodeStart += node.length;
      node = text.nextNode() as Text | null;
    }
    if (!node) return [null];
    const localStart = start - nodeStart;
    range.setStart(node, localStart);
    range.setEnd(node, localStart + 1);
    return [range.getBoundingClientRect()];
  });
}

type HeadingTextProps = { title: string; reduce?: boolean };
type TitleProps = HeadingTextProps & { reduce: boolean };
type TitleState = { current: string; parts: TitlePart[] | null };

export class RollingHeading extends Component<TitleProps, TitleState, (DOMRect | null)[] | null> {
  private heading = createRef<HTMLSpanElement>();
  state: TitleState = { current: this.props.title, parts: null };

  static getDerivedStateFromProps(
    { title, reduce }: TitleProps,
    state: TitleState,
  ): TitleState | null {
    if (state.current !== title) {
      return { current: title, parts: reduce ? null : titleParts(state.current, title) };
    }
    return reduce && state.parts ? { current: title, parts: null } : null;
  }

  getSnapshotBeforeUpdate(_props: TitleProps, previous: TitleState) {
    const { current, parts } = this.state;
    const heading = this.heading.current;
    // Read the visible position before React replaces the title, including any motion in progress.
    return heading && parts && previous.current !== current
      ? sharedPositions(heading, parts, 'previous')
      : null;
  }

  componentDidUpdate(_props: TitleProps, _state: TitleState, before: (DOMRect | null)[] | null) {
    const heading = this.heading.current;
    const { parts } = this.state;
    if (!heading || !parts || !before?.length) return;

    const after = sharedPositions(heading, parts, 'current');
    const easing =
      getComputedStyle(heading).getPropertyValue('--ease-in-out').trim() || 'ease-in-out';
    heading.querySelectorAll('.animated-title-shared').forEach((word, i) => {
      const from = before[i];
      const to = after[i];
      if (!from || !to) return;
      const x = from.left - to.left;
      const y = from.top - to.top;
      if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) return;
      word.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'translate(0, 0)' }], {
        duration: 220,
        easing,
        fill: 'backwards',
      });
    });
  }

  render() {
    const { current: title, parts } = this.state;
    return (
      <span ref={this.heading}>
        {parts ? (
          <span
            key={title}
            onAnimationEnd={(event) => {
              if (event.animationName === 'animated-title-enter') {
                this.setState((active) => (active.parts === parts ? { parts: null } : null));
              }
            }}
          >
            {parts.map(({ previous, current }, index) =>
              previous === current ? (
                <span key={index} className="animated-title-shared">
                  {current}
                </span>
              ) : (
                <span key={index} className="animated-title-change">
                  {previous && (
                    <span className="animated-title-outgoing" aria-hidden="true">
                      {previous}
                    </span>
                  )}
                  <span className="animated-title-incoming">{current}</span>
                </span>
              ),
            )}
          </span>
        ) : (
          title
        )}
      </span>
    );
  }
}

export function AnimatedHeadingText({ reduce, title }: HeadingTextProps) {
  const reduced = useReducedUiMotion();
  return <RollingHeading title={title} reduce={reduced || !!reduce} />;
}

export function AnimatedPageHeading({ id, ...props }: HeadingTextProps & { id?: string }) {
  return (
    <h1 id={id} className="animated-page-heading" aria-label={props.title}>
      <AnimatedHeadingText {...props} />
    </h1>
  );
}
