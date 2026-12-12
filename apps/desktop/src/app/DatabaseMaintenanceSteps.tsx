import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, ProgressCircle, ScrollShadow } from '@islune/ui';
import { ArrowRight, Check, ChevronDown, CircleAlert } from 'lucide-react';
import { AnimatePresence, LayoutGroup, motion, useIsPresent, usePresenceData } from 'motion/react';
import { databaseStepIndex, databaseSteps, type MaintenanceStatus } from './storage-preview';

const easeOut = [0.23, 1, 0.32, 1] as const;
const rowHeight = 34;
const previousStepPeek = 16;
const expandedHeightLimit = rowHeight * 3 + 10;
const StepViewport = motion.create(ScrollShadow);
type StepState = 'complete' | 'pending' | 'failed' | 'active';

function viewportLimit() {
  return Math.min(
    expandedHeightLimit,
    Math.max(rowHeight * 2, Math.floor(window.innerHeight * 0.36)),
  );
}

function StepContents({
  label,
  state,
  position,
  progress,
}: {
  label: string;
  state: StepState;
  position: number;
  progress: number | null;
}) {
  const present = useIsPresent();
  const current = usePresenceData() as { index: number; done: boolean } | undefined;
  const displayed =
    !present && current && (position < current.index || current.done) ? 'complete' : state;
  const value = displayed === 'complete' ? 100 : displayed === 'pending' ? 0 : (progress ?? 0);
  const stateText = { complete: '已完成', pending: '等待中', failed: '未完成', active: '执行中' }[
    displayed
  ];

  return (
    <>
      <span className="database-maintenance-steps__icon" data-state={displayed} aria-hidden="true">
        {displayed === 'complete' && <Check size={16} />}
        {displayed === 'active' && <ArrowRight size={16} />}
        {displayed === 'failed' && <CircleAlert size={16} />}
      </span>
      <span>{label}</span>
      <ProgressCircle
        aria-label={label + '，' + stateText}
        size="sm"
        color={displayed === 'failed' ? 'danger' : displayed === 'complete' ? 'success' : 'accent'}
        value={value}
      >
        <ProgressCircle.Track>
          <ProgressCircle.TrackCircle />
          <ProgressCircle.FillCircle />
        </ProgressCircle.Track>
      </ProgressCircle>
    </>
  );
}

export function DatabaseMaintenanceSteps({
  status,
  reducedMotion,
}: {
  status: MaintenanceStatus;
  reducedMotion: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [maxHeight, setMaxHeight] = useState(viewportLimit);
  const viewport = useRef<HTMLDivElement>(null);
  const wasExpanded = useRef(false);
  const listId = useId();
  const steps = databaseSteps(status.kind);
  const done = status.phase === 'done';
  const index = databaseStepIndex(status);
  const failed = status.phase === 'failed' || status.phase === 'retry';
  const visible = steps
    .map((label, position) => ({ label, position }))
    .filter(({ position }) => expanded || position === index);
  const transition = { duration: reducedMotion ? 0.12 : 0.22, ease: easeOut };
  const shift = !reducedMotion;
  const listHeight = steps.length * rowHeight;
  const height = expanded ? Math.min(listHeight, maxHeight) : rowHeight;
  const overflow = expanded && height < listHeight;
  const currentOffset = expanded ? index * rowHeight : 0;
  const scrollTarget = overflow
    ? Math.min(Math.max(0, currentOffset - previousStepPeek), listHeight - height)
    : 0;

  useEffect(() => {
    const resize = () => setMaxHeight(viewportLimit());
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  useLayoutEffect(() => {
    const scroll = viewport.current;
    if (!scroll) return;
    if (overflow && wasExpanded.current && !reducedMotion) {
      scroll.scrollTo({ top: scrollTarget, behavior: 'smooth' });
    } else {
      scroll.scrollTop = scrollTarget;
    }
    wasExpanded.current = expanded;
  }, [expanded, overflow, scrollTarget, reducedMotion]);

  return (
    <LayoutGroup>
      <div className="database-maintenance-steps" data-expanded={expanded || undefined}>
        <p className="database-maintenance-steps__announcement" role="status">
          {done ? '全部步骤已完成' : failed ? '操作未完成，' + steps[index] : steps[index]}
        </p>
        <StepViewport
          className="database-maintenance-steps__viewport"
          ref={viewport}
          id={listId}
          orientation="vertical"
          size={18}
          hideScrollBar
          isEnabled={overflow}
          role="region"
          aria-label="数据库步骤滚动区"
          tabIndex={overflow ? 0 : undefined}
          style={{ height }}
          layoutScroll
          onTransitionEnd={(event) => {
            if (
              overflow &&
              event.target === event.currentTarget &&
              event.propertyName === 'height'
            ) {
              event.currentTarget.scrollTo({ top: scrollTarget, behavior: 'smooth' });
            }
          }}
        >
          <ol className="database-maintenance-steps__list" aria-label="数据库维护步骤">
            <AnimatePresence initial={false} mode="popLayout" custom={{ index, done }}>
              {visible.map(({ position, label }) => {
                const state =
                  done || position < index
                    ? 'complete'
                    : position !== index
                      ? 'pending'
                      : failed
                        ? 'failed'
                        : 'active';
                return (
                  <motion.li
                    key={label}
                    className="database-maintenance-steps__row"
                    data-state={state}
                    aria-current={position === index && !done ? 'step' : undefined}
                    style={{ height: rowHeight }}
                    layout={shift ? 'position' : false}
                    initial={{
                      opacity: 0,
                      transform: shift ? 'translateY(12px)' : 'none',
                      filter: shift ? 'blur(3px)' : 'none',
                    }}
                    animate={{ opacity: 1, transform: 'none', filter: 'none' }}
                    exit={{
                      opacity: 0,
                      transform: shift ? 'translateY(-12px)' : 'none',
                      filter: shift ? 'blur(3px)' : 'none',
                    }}
                    transition={transition}
                  >
                    <StepContents
                      label={label}
                      state={state}
                      position={position}
                      progress={status.percent}
                    />
                  </motion.li>
                );
              })}
            </AnimatePresence>
          </ol>
        </StepViewport>
        <div className="database-maintenance-steps__toggle">
          <Button
            variant="ghost"
            isIconOnly
            aria-label={expanded ? '收起步骤' : '展开全部步骤'}
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={() => setExpanded((value) => !value)}
          >
            <ChevronDown size={16} aria-hidden="true" />
          </Button>
        </div>
      </div>
    </LayoutGroup>
  );
}
