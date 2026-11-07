import { visibleNoteRows } from './NoteRowMotion';

function firstLine(element: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getClientRects()[0] ?? element.getBoundingClientRect();
}

export function captureEditorTitle(pane: HTMLElement) {
  const title = pane.querySelector<HTMLElement>('.notes-editor .editor-title');
  if (!title) return;
  const { x, y } = title.getBoundingClientRect();
  const input = title instanceof HTMLInputElement;
  return { x, y, text: input ? title.value || title.placeholder : title.textContent, wrap: !input };
}

export function animateNoteTransition(
  link: HTMLElement,
  pane: HTMLElement,
  workspace: HTMLElement,
  wrapTitle: boolean,
  fromEditor?: NonNullable<ReturnType<typeof captureEditorTitle>>,
) {
  const list = link.closest<HTMLElement>('.notes-library-list');
  const selected = link.closest<HTMLElement>('.notes-library-entry');
  const title = link.querySelector<HTMLElement>('.notes-library-text > strong');
  if (!list || !selected || !title) return;
  const paneBounds = pane.getBoundingClientRect();
  const workspaceBounds = workspace.getBoundingClientRect();
  const selectedBounds = selected.getBoundingClientRect();
  if (selectedBounds.bottom <= paneBounds.top || selectedBounds.top >= paneBounds.bottom) return;
  const selectedBackground = getComputedStyle(selected).backgroundColor;

  const layer = document.createElement('div');
  layer.className = 'notes-open-backdrop';
  layer.inert = true;
  layer.setAttribute('aria-hidden', 'true');
  Object.assign(layer.style, {
    top: `${paneBounds.top - workspaceBounds.top}px`,
    left: `${paneBounds.left - workspaceBounds.left}px`,
    width: `${paneBounds.width}px`,
    height: `${paneBounds.height}px`,
  });

  function copyAt(element: HTMLElement, bounds: DOMRect, container: HTMLElement, offsetTop = 0) {
    const copy = element.cloneNode(true) as HTMLElement;
    copy.removeAttribute('data-motion-row');
    copy.querySelectorAll('[id]').forEach((child) => child.removeAttribute('id'));
    Object.assign(copy.style, {
      position: 'absolute',
      top: `${bounds.top - paneBounds.top - offsetTop}px`,
      left: `${bounds.left - paneBounds.left}px`,
      width: `${bounds.width}px`,
      height: `${bounds.height}px`,
      margin: '0',
    });
    container.append(copy);
    return copy;
  }

  const upper = document.createElement('div');
  const lower = document.createElement('div');
  for (const group of [upper, lower]) group.className = 'notes-open-group';
  const upperHeight = Math.max(0, selectedBounds.top - paneBounds.top);
  const lowerTop = Math.min(paneBounds.height, selectedBounds.bottom - paneBounds.top);
  upper.style.bottom = `${paneBounds.height - upperHeight}px`;
  lower.style.top = `${lowerTop}px`;
  const upperRows = list.cloneNode(false) as HTMLElement;
  const lowerRows = list.cloneNode(false) as HTMLElement;
  upper.append(upperRows);
  lower.append(lowerRows);
  layer.append(upper, lower);

  let distanceUp = 0;
  let distanceDown = 0;
  for (const { node, bounds } of visibleNoteRows(list, paneBounds).values()) {
    if (node === selected) continue;
    if (bounds.top < selectedBounds.top) {
      copyAt(node, bounds, upperRows);
      distanceUp = Math.max(distanceUp, bounds.bottom - paneBounds.top);
    } else {
      copyAt(node, bounds, lowerRows, lowerTop);
      distanceDown = Math.max(distanceDown, paneBounds.bottom - bounds.top);
    }
  }
  for (const element of list.parentElement?.children ?? []) {
    if (element === list || !(element instanceof HTMLElement)) continue;
    const bounds = element.getBoundingClientRect();
    if (bounds.bottom > paneBounds.top && bounds.top < paneBounds.bottom) {
      copyAt(element, bounds, upper);
      distanceUp = Math.max(distanceUp, bounds.bottom - paneBounds.top);
    }
  }
  const selectedRows = list.cloneNode(false) as HTMLElement;
  const source = copyAt(selected, selectedBounds, selectedRows);
  source.style.backgroundColor = selectedBackground;
  layer.append(selectedRows);

  // Use the editor's own layout and type rules to measure the landing position.
  const editor = document.createElement('section');
  editor.className = 'editor-pane notes-editor';
  const topbar = document.createElement('div');
  topbar.className = 'notes-editor-topbar';
  const titleField = document.createElement('div');
  titleField.className = 'notes-title-field';
  const heading = document.createElement('h1');
  heading.className = 'editor-title notes-static-title notes-open-title';
  if (!wrapTitle) heading.dataset.singleLine = '';
  heading.textContent = fromEditor?.text ?? title.textContent;
  titleField.append(heading);
  editor.append(topbar, titleField);
  layer.append(editor);

  const from = firstLine(title);
  const fontSize = Number.parseFloat(getComputedStyle(title).fontSize);
  const easing = getComputedStyle(pane).getPropertyValue('--ease-out').trim() || 'ease-out';
  workspace.append(layer);
  const to = firstLine(heading);
  const box = heading.getBoundingClientRect();
  const scale = fontSize / Number.parseFloat(getComputedStyle(heading).fontSize);
  const dx = from.left - box.left - (to.left - box.left) * scale;
  const dy = from.top - box.top - (to.top - box.top) * scale;
  const endX = fromEditor ? fromEditor.x - box.x : 0;
  const endY = fromEditor ? fromEditor.y - box.y : 0;

  const exitDuration = distanceUp || distanceDown ? 280 : 0;
  const exitBlur = 5 * 0.8;
  // With ease-in-out, 44% of the time is about 40% of the travel.
  const titleDelay = exitDuration * 0.44;
  const titleDuration = 240;
  const duration = titleDelay + titleDuration;
  const animations: Animation[] = [];
  for (const [group, distance] of [
    [upper, -distanceUp],
    [lower, distanceDown],
  ] as const) {
    if (!distance) continue;
    animations.push(
      group.animate(
        [
          { transform: 'translateY(0)', filter: 'blur(0px)' },
          {
            transform: `translateY(${distance + Math.sign(distance) * exitBlur * 3}px)`,
            filter: `blur(${exitBlur}px)`,
          },
        ],
        { duration: exitDuration, easing: 'ease-in-out', fill: 'both' },
      ),
    );
  }
  const titleMotion = heading.animate(
    [
      { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, opacity: 0 },
      { transform: `translate(${endX}px, ${endY}px) scale(1)`, opacity: 1 },
    ],
    { delay: titleDelay, duration: titleDuration, easing, fill: 'both' },
  );
  titleMotion.id = 'notes-open-title';
  animations.push(
    titleMotion,
    source.animate([{ opacity: 1 }, { opacity: 0 }], {
      delay: titleDelay,
      duration: 90,
      easing,
      fill: 'both',
    }),
  );
  for (const animation of animations) {
    animation.pause();
    if (fromEditor) animation.playbackRate = -1;
    animation.currentTime = fromEditor ? duration : 0;
  }

  let previousTime: number | undefined;
  let elapsed = 0;
  const step = (time: number) => {
    if (titleMotion.playState === 'finished') return;
    const delta = previousTime === undefined ? 0 : time - previousTime;
    previousTime = time;
    // Resume near the last painted position when a cold WebView frame stalls.
    elapsed = Math.min(duration, elapsed + (delta > 50 ? 16 : delta));
    if (elapsed >= duration) {
      for (const animation of animations) animation.finish();
      return;
    }
    for (const animation of animations)
      animation.currentTime = fromEditor ? duration - elapsed : elapsed;
    frame = requestAnimationFrame(step);
  };
  let frame = requestAnimationFrame(step);
  return {
    finished: titleMotion.finished,
    dispose: () => {
      cancelAnimationFrame(frame);
      for (const animation of animations) animation.cancel();
      layer.remove();
    },
  };
}
