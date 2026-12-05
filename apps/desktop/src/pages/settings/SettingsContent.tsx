import { Component, createRef, type ReactNode, type RefObject } from 'react';

interface Props {
  children: ReactNode;
  heading: ReactNode;
  label: string;
  position: number;
  skipMotion: boolean;
  targetId?: string;
  viewportRef: RefObject<HTMLDivElement | null>;
}

interface Snapshot {
  scrollTop: number;
  outgoing?: { copy: HTMLDivElement; height: number };
}

const duration = 290;
const taper = 0.18;

function slideFrames(direction: number, height: number): [Keyframe, Keyframe] {
  const half = (direction * height) / 2;
  // Translate around the stationary edge within the transform so the origin stays fixed.
  const transform = (distance: number, amount: number) =>
    `translateY(${distance}%) translateY(${-half}px) matrix3d(
      1, 0, 0, 0,
      0, ${1 + amount}, 0, ${(direction * amount) / height},
      0, 0, 1, 0,
      0, 0, 0, 1
    ) translateY(${half}px)`;
  return [
    { transform: transform(0, 0), opacity: 1 },
    { transform: transform(direction * 100, taper), opacity: 0.45 },
  ];
}

export class SettingsContent extends Component<Props, object, Snapshot | null> {
  private stage = createRef<HTMLDivElement>();
  private exitLayer?: HTMLDivElement;
  private animations: Animation[] = [];

  getSnapshotBeforeUpdate(previous: Props) {
    const { position, skipMotion, targetId, viewportRef } = this.props;
    const viewport = viewportRef.current;
    const pageChanged = previous.position !== position;
    if (!viewport || (!pageChanged && previous.targetId === targetId)) return null;

    const scrollTop = viewport.scrollTop;
    if (!pageChanged || skipMotion || this.exitLayer) return { scrollTop };
    const height = viewport.clientHeight;
    if (!height) return { scrollTop };

    // Capture the visible outgoing scroll position before React replaces the live controls.
    const copy = viewport.cloneNode(true) as HTMLDivElement;
    copy.classList.remove('settings-menu-content');
    copy.dataset.settingsOutgoing = '';
    copy.inert = true;
    copy.setAttribute('aria-hidden', 'true');
    copy.removeAttribute('tabindex');
    for (const node of copy.querySelectorAll('[id], [name], [form], [autofocus]')) {
      node.removeAttribute('id');
      node.removeAttribute('name');
      node.removeAttribute('form');
      node.removeAttribute('autofocus');
    }
    const moving = viewport.querySelectorAll<HTMLElement>('[data-settings-snapshot-motion]');
    copy.querySelectorAll<HTMLElement>('[data-settings-snapshot-motion]').forEach((node, index) => {
      const visible = getComputedStyle(moving[index]!);
      node.style.transform = visible.transform;
      node.style.opacity = visible.opacity;
    });
    return { scrollTop, outgoing: { copy, height } };
  }

  componentDidUpdate(previous: Props, _state: object, snapshot: Snapshot | null) {
    const { position, skipMotion, viewportRef } = this.props;
    if (skipMotion) this.stop();
    if (!snapshot) return;

    const { scrollTop, outgoing } = snapshot;
    const viewport = viewportRef.current!;
    if (outgoing) this.stage.current!.append(outgoing.copy);
    if (scrollTop) {
      viewport.scrollTop = 0;
      if (outgoing) outgoing.copy.scrollTop = scrollTop;
    }

    // Keep the current slide in flight if another category is chosen before it settles.
    if (!outgoing) return;
    const { copy, height } = outgoing;
    const direction = Math.sign(position - previous.position);
    const options: KeyframeAnimationOptions = { duration, easing: 'ease-in-out', fill: 'both' };
    this.exitLayer = copy;
    this.animations = [
      copy.animate(slideFrames(-direction, height), options),
      viewport.animate(slideFrames(direction, height).reverse(), options),
    ];
    this.animations[1].onfinish = () => this.stop();
  }

  componentWillUnmount() {
    this.stop();
  }

  private stop() {
    for (const animation of this.animations) {
      animation.onfinish = null;
      animation.cancel();
    }
    this.animations = [];
    this.exitLayer?.remove();
    this.exitLayer = undefined;
  }

  render() {
    const { children, heading, label, viewportRef } = this.props;
    return (
      <div data-settings-section role="region" aria-label={label}>
        {heading}
        <div data-settings-stage ref={this.stage}>
          <div className="settings-menu-content" ref={viewportRef} tabIndex={0}>
            {children}
          </div>
        </div>
      </div>
    );
  }
}
