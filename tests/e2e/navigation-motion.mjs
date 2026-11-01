// Shared by browser and native WebView2 tests. Observe the rendered shape from
// the actual pointer event, including re-grabs before the release has finished.
export function observeNavigationPresses() {
  const host = document.querySelector('.glass-segmented');
  const thumb = host.querySelector('.glass-segmented__thumb');
  const events = new AbortController();
  const frames = [];
  let gesture = 0;
  let phase = 'idle';
  let frame;
  const sample = () => {
    if (phase === 'idle') return;
    const matrix = new DOMMatrixReadOnly(getComputedStyle(thumb).transform);
    frames.push({
      gesture,
      phase,
      sx: matrix.a,
      sy: matrix.d,
      pressure: Number(host.style.getPropertyValue('--control-press')),
    });
  };
  host.addEventListener(
    'pointerdown',
    () => {
      gesture++;
      phase = 'pressed';
      sample();
    },
    { capture: true, signal: events.signal },
  );
  host.addEventListener(
    'pointerup',
    () => {
      phase = 'released';
      sample();
    },
    { capture: true, signal: events.signal },
  );
  const tick = () => {
    sample();
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  window.navigationPressCapture = () => {
    cancelAnimationFrame(frame);
    events.abort();
    return { frames, dpr: devicePixelRatio };
  };
}

export function finishNavigationPresses() {
  return window.navigationPressCapture();
}

export function navigationPressIssues({ frames }) {
  const issues = new Set();
  for (let index = 0; index < frames.length; index++) {
    const current = frames[index];
    for (const key of ['sx', 'sy']) {
      if (current[key] < 1 - 0.00002 || current[key] > 1.5 + 0.00002)
        issues.add(`${key} overshot its resting or held shape`);
    }
    const previous = frames[index - 1];
    if (!previous || current.gesture !== previous.gesture || current.phase !== previous.phase)
      continue;
    for (const key of ['sx', 'sy', 'pressure']) {
      const delta = current[key] - previous[key];
      if (current.phase === 'pressed' ? delta < -0.00002 : delta > 0.00002)
        issues.add(`${key} reversed while ${current.phase} in gesture ${current.gesture}`);
    }
  }
  if (
    new Set(frames.filter((frame) => frame.phase === 'pressed').map((frame) => frame.gesture))
      .size !== 3
  )
    issues.add('Three native presses must be observed');
  return [...issues];
}

// Keep the final real pointer timestamp alongside the rendered motion, so the
// regression catches a stretched hold followed by a separate late contraction.
export function observeNavigationDrag() {
  const host = document.querySelector('.glass-segmented');
  const surface = host.querySelector('.glass-segmented__surface');
  const thumb = host.querySelector('.glass-segmented__thumb');
  const events = new AbortController();
  const frames = [];
  const moves = [];
  let lastMove = 0;
  let frame;
  host.addEventListener(
    'pointermove',
    (event) => {
      lastMove = performance.now();
      moves.push({
        t: lastMove,
        pointerX: event.clientX,
        x: new DOMMatrixReadOnly(getComputedStyle(surface).transform).e,
      });
    },
    {
      capture: true,
      signal: events.signal,
    },
  );
  const sample = () => {
    const shape = new DOMMatrixReadOnly(getComputedStyle(thumb).transform);
    frames.push({
      t: performance.now(),
      x: new DOMMatrixReadOnly(getComputedStyle(surface).transform).e,
      sx: shape.a,
      sy: shape.d,
      pressure: Number(host.style.getPropertyValue('--control-press')),
      selected: [...host.querySelectorAll('[role="tab"]')].findIndex(
        (tab) => tab.getAttribute('aria-selected') === 'true',
      ),
    });
    frame = requestAnimationFrame(sample);
  };
  frame = requestAnimationFrame(sample);
  window.navigationDragCapture = () => {
    cancelAnimationFrame(frame);
    events.abort();
    return { frames, lastMove, moves };
  };
}

export function finishNavigationDrag() {
  return window.navigationDragCapture();
}

export function navigationRecoveryIssues({ frames, lastMove }) {
  const peak = Math.max(...frames.map((frame) => frame.sx));
  const starting = frames.find((frame) => frame.t >= lastMove + 70);
  const early = frames.find((frame) => frame.t >= lastMove + 120);
  const settled = frames.find((frame) => frame.t >= lastMove + 250);
  const issues = [];
  if (!lastMove || frames.length < 15) issues.push('Capture a real drag and its recovery');
  if (peak < 1.51) issues.push('Keep visible stretch during movement');
  if (!starting || starting.sx >= peak - 0.005)
    issues.push('Begin contracting during deceleration instead of holding the maximum stretch');
  if (!early || early.sx > 1.5 + (peak - 1.5) / 2)
    issues.push('Recover at least half the stretch within 120 ms of stopping');
  if (!settled || settled.sx > 1.505) issues.push('Finish recovering within 250 ms of stopping');
  return issues;
}
