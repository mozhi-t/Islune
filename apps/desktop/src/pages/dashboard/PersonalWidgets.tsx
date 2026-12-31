import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { ImagePlus, Minus, Plus } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogFooter,
  SegmentedControl,
  Select,
  Slider,
  Textarea,
  useReducedUiMotion,
} from '@islune/ui';
import { PhotoImage, PhotoGallery } from './PhotoGallery';
import { assemblePhoto } from './photo-assembly';
import { useAppStore } from '../../stores/app';
import { prepareCardDissolve } from '../../app/card-particles';
import { PanelTour } from '../../app/onboarding/PanelTour';
import { TourExitContext } from '../../app/onboarding/tourSession';
import type { Widget } from './layout';
import { maxPhotos, photoOptions, photos, readPhoto, type PhotoRef } from './photos';

type PersonalProps = { item?: Widget; update?: (settings: Widget['settings']) => void };
const horizontal = ['left', 'center', 'right'] as const;
const vertical = ['flex-start', 'center', 'flex-end'] as const;
const fallback = '自定义文本';
const fonts = [
  { id: 'default', name: '默认字体', family: 'inherit' },
  { id: 'yahei', name: '微软雅黑', family: '"Microsoft YaHei", "PingFang SC", sans-serif' },
  { id: 'song', name: '宋体', family: '"SimSun", "Songti SC", serif' },
  { id: 'kai', name: '楷体', family: '"KaiTi", "Kaiti SC", cursive' },
  { id: 'fang', name: '仿宋', family: '"FangSong", "STFangsong", serif' },
  { id: 'mono', name: '等宽字体', family: '"Cascadia Mono", Consolas, "SimSun", monospace' },
];
function fontFor(id: unknown) {
  return fonts.find((f) => f.id === id) ?? fonts[0];
}
function fontSize(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 10 && value <= 96
    ? Math.round(value)
    : 0;
}
function alignment(settings?: Widget['settings']) {
  const n = settings?.alignment;
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 9 ? n : 4;
}

export function TextWidget({ item, update }: PersonalProps) {
  const value = item?.settings.text;
  const text = typeof value === 'string' && value.trim() ? value : fallback;
  const position = alignment(item?.settings);
  return (
    <Button
      className="tile-action"
      variant="ghost"
      aria-label={'切换对齐方式，' + text}
      title={text + '\n单击切换对齐方式，右键修改文本'}
      onClick={() => update?.({ ...item?.settings, alignment: (position + 1) % 9 })}
    >
      <TextContent
        text={text}
        position={position}
        font={fontFor(item?.settings.font).id}
        size={fontSize(item?.settings.fontSize)}
      />
    </Button>
  );
}

function TextContent({
  text,
  position,
  font,
  size,
}: {
  text: string;
  position: number;
  font: string;
  size: number;
}) {
  const area = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = area.current!;
    const probe = node.lastElementChild as HTMLElement;
    // Measure actual line breaks, including user newlines and mixed fonts, independently of the animation.
    const observer = new ResizeObserver(
      ([
        {
          contentRect: { width, height },
        },
      ]) => {
        if (!width || !height) return;
        let low = 1,
          high = size || Math.min(128, Math.min(width, height) * 0.38);
        probe.style.fontSize = high + 'px';
        const fits = () =>
          probe.scrollHeight <= Math.round(height) && probe.scrollWidth <= probe.clientWidth;
        if (fits()) low = high;
        while (high - low > 0.5) {
          const size = (high + low) / 2;
          probe.style.fontSize = size + 'px';
          if (fits()) low = size;
          else high = size;
        }
        node.style.fontSize = low + 'px';
      },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, font, size]);
  return (
    <span
      className="personal-text"
      ref={area}
      style={{
        fontFamily: fontFor(font).family,
        textAlign: horizontal[position % 3],
        justifyContent: vertical[Math.floor(position / 3)],
      }}
    >
      <span key={position}>{text}</span>
      <span aria-hidden className="text-measure">
        {text}
      </span>
    </span>
  );
}

function PhotoInput({
  remaining,
  add,
  initial,
  onBusy,
}: {
  initial?: boolean;
  onBusy?: (busy: boolean) => void;
  remaining: number;
  add: (images: PhotoRef[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  // A large selection may finish after a layout change or after the picker has closed.
  const latestAdd = useRef(add);
  useLayoutEffect(() => {
    latestAdd.current = add;
  }, [add]);
  const notify = useAppStore((s) => s.notify);
  const [busy, setBusy] = useState(false);

  async function select(files: File[]) {
    if (!files.length) return;
    setBusy(true);
    onBusy?.(true);
    try {
      if (files.length > remaining)
        notify('每个组件最多 6 张图片，本次仅添加前 ' + remaining + ' 张', 'info');
      const images: PhotoRef[] = [];
      for (const file of files.slice(0, remaining)) images.push(await readPhoto(file));
      if (input.current) latestAdd.current(images);
    } catch {
      notify('图片导入失败，请选择其他图片重试', 'error');
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  }
  return (
    <>
      <input
        hidden
        ref={input}
        multiple
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        onChange={(e) => {
          void select(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      <Button
        variant="ghost"
        className={initial ? 'tile-action' : 'photo-add'}
        disabled={busy}
        aria-label={initial ? '导入图片' : '添加图片'}
        onClick={() => input.current?.click()}
      >
        {initial ? (
          <span className="photo-prompt">
            <i aria-hidden />
            <ImagePlus />
            {busy ? '正在导入…' : '导入图片'}
          </span>
        ) : busy ? (
          '…'
        ) : (
          <Plus />
        )}
      </Button>
    </>
  );
}

export function Photo({ item, update }: PersonalProps) {
  const images = photos(item?.settings);
  const options = photoOptions(item?.settings);
  if (images.length) return <PhotoGallery images={images} {...options} />;
  return (
    <PhotoInput remaining={maxPhotos} initial add={(images) => update?.({ ...options, images })} />
  );
}

type Thumbnail = { key: string; photo: PhotoRef; fresh: boolean };
function PhotoTray({
  tiles,
  setTiles,
  setBusy,
}: {
  tiles: Thumbnail[];
  setTiles: React.Dispatch<React.SetStateAction<Thumbnail[]>>;
  setBusy: (value: boolean) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const reduced = useReducedUiMotion();
  const previous = useRef(new Map<Element, number>());
  useLayoutEffect(() => {
    const node = row.current!;
    const offsets = new Map<Element, number>();
    for (const tile of node.querySelectorAll<HTMLElement>('.personal-thumbnail,.photo-add')) {
      const before = previous.current.get(tile);
      const x = tile.offsetLeft;
      offsets.set(tile, x);
      if (!reduced && before !== undefined && before !== x)
        tile.animate(
          [{ transform: 'translateX(' + (before - x) + 'px)' }, { transform: 'translateX(0)' }],
          {
            duration: 220,
            easing: getComputedStyle(node).getPropertyValue('--ease-out').trim() || 'ease-out',
          },
        );
    }
    if (offsets.size > previous.current.size && node.scrollWidth > node.clientWidth)
      node.scrollTo({ left: node.scrollWidth, behavior: reduced ? 'instant' : 'smooth' });
    previous.current = offsets;
  }, [tiles, reduced]);
  return (
    <div className="personal-images" ref={row}>
      {tiles.map(({ photo, key, fresh }, i) => (
        <div
          className="personal-thumbnail"
          key={key}
          ref={fresh && !reduced ? assemblePhoto : undefined}
        >
          <PhotoImage photo={photo} />
          <Button
            variant="ghost"
            className="photo-minus"
            aria-label={'删除第 ' + (i + 1) + ' 张图片'}
            onClick={(e) => {
              const node = e.currentTarget.closest<HTMLElement>('.personal-thumbnail');
              if (node) prepareCardDissolve(node)?.();
              setTiles((list) => list.filter((tile) => tile.key !== key));
            }}
          >
            <Minus />
          </Button>
        </div>
      ))}
      {tiles.length < maxPhotos && (
        <PhotoInput
          remaining={maxPhotos - tiles.length}
          onBusy={setBusy}
          add={(added) =>
            setTiles((list) => [
              ...list,
              ...added.map((photo) => ({ key: crypto.randomUUID(), photo, fresh: true })),
            ])
          }
        />
      )}
    </div>
  );
}

const alignOptions = (labels: string[]) => labels.map((label, i) => ({ value: String(i), label }));
export function PersonalDialog({
  item,
  apply,
  close,
}: {
  item: Widget;
  apply: (settings: Widget['settings']) => void;
  close: () => void;
}) {
  const picture = item.widgetId === 'photo';
  const practicing = !!useContext(TourExitContext) && !picture;
  const [lesson, setLesson] = useState(0);
  const [text, setText] = useState(
    typeof item.settings.text === 'string' ? item.settings.text : '',
  );
  const [position, setPosition] = useState(() => alignment(item.settings));
  const [tiles, setTiles] = useState<Thumbnail[]>(() =>
    photos(item.settings).map((photo, index) => ({ key: String(index), photo, fresh: false })),
  );
  const images = tiles.map((tile) => tile.photo);
  const [options, setOptions] = useState(() => photoOptions(item.settings));
  const [font, setFont] = useState(() => fontFor(item.settings.font).id);
  const [size, setSize] = useState(() => fontSize(item.settings.fontSize));
  const aspect = Math.min(2.5, Math.max(0.5, item.w / item.h));
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open
      title={picture ? '替换图片' : '修改文本'}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {picture ? (
        <div className="photo-editor">
          {!!images.length && (
            <div className="photo-stage">
              <div className="photo-preview" style={{ aspectRatio: aspect }}>
                <PhotoGallery images={images} {...options} />
              </div>
            </div>
          )}
          <PhotoTray tiles={tiles} setTiles={setTiles} setBusy={setBusy} />
          {images.length > 1 && (
            <div className="personal-setting">
              展示方式
              <SegmentedControl
                label="展示方式"
                value={options.mode}
                options={[
                  { value: 'grid', label: '多宫格' },
                  { value: 'swipe', label: '拖动切换' },
                ]}
                onValueChange={(mode) => setOptions(photoOptions({ ...options, mode }))}
              />
            </div>
          )}
          {!!images.length && (images.length === 1 || options.mode === 'grid') && (
            <div className="personal-setting">
              填充方式
              <SegmentedControl
                label="填充方式"
                value={options.fit}
                options={[
                  { value: 'cover', label: '裁剪填满' },
                  { value: 'contain', label: '完整显示' },
                  { value: 'fill', label: '拉伸填满' },
                ]}
                onValueChange={(fit) => setOptions(photoOptions({ ...options, fit }))}
              />
            </div>
          )}
          {images.length > 1 && options.mode === 'swipe' && (
            <p className="photo-hint">按住图片左右拖动，或使用方向键切换。</p>
          )}
        </div>
      ) : (
        <div className="personal-editor">
          <div className="personal-compose">
            <Textarea
              aria-label="显示文本"
              placeholder="输入要显示的文字"
              autoFocus
              rows={4}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                if (practicing) setLesson(e.target.value.trim() ? 1 : 0);
              }}
            />
            <div className="text-preview" aria-hidden>
              <TextContent
                text={text.trim() ? text : fallback}
                font={font}
                size={size}
                position={position}
              />
            </div>
          </div>
          <div className="personal-setting">
            字体
            <Select aria-label="字体" value={font} onChange={(e) => setFont(e.target.value)}>
              {fonts.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="personal-setting">
            <span>字号</span>
            <div className="personal-size">
              <Slider
                aria-label="字号"
                min={10}
                max={96}
                step={1}
                value={size || 24}
                onChange={(e) => setSize(Number(e.target.value))}
              />
              <output>{size ? size + ' px' : '自动'}</output>
              <Button
                variant="ghost"
                aria-label="恢复自动字号"
                title="恢复自动字号"
                disabled={!size}
                onClick={() => setSize(0)}
              >
                重置
              </Button>
            </div>
          </div>
          <div className="personal-setting">
            水平对齐
            <SegmentedControl
              label="水平对齐"
              options={alignOptions(['靠左', '居中', '靠右'])}
              value={String(position % 3)}
              onValueChange={(value) => setPosition(position - (position % 3) + Number(value))}
            />
          </div>
          <div className="personal-setting">
            垂直对齐
            <SegmentedControl
              label="垂直对齐"
              options={alignOptions(['顶部', '居中', '底部'])}
              value={String(Math.floor(position / 3))}
              onValueChange={(value) => setPosition((position % 3) + Number(value) * 3)}
            />
          </div>
        </div>
      )}
      <DialogFooter>
        <Button onClick={close}>取消</Button>
        <Button
          variant="primary"
          data-tour={practicing ? 'apply-text' : undefined}
          disabled={busy || (!picture && !text.trim())}
          onClick={() =>
            apply(
              picture
                ? { images, ...options }
                : { text, alignment: position, font, fontSize: size },
            )
          }
        >
          应用
        </Button>
      </DialogFooter>
      {practicing && (
        <DialogFooter className="tour-hint-footer">
          <PanelTour
            index={lesson}
            onChange={setLesson}
            steps={[
              {
                target: '.dialog-body',
                title: '写下想显示的文字',
                text: '试着输入一句提醒，右侧会实时预览。向下滚动还可以调整字体、字号和对齐方式。',
                action: text.trim() ? undefined : '输入文字',
                input: true,
              },
              {
                target: '[data-tour="apply-text"]',
                title: '预览修改效果',
                text: '写好后点击「应用」，看看小组件在主页上的效果。这次修改只在练习中显示。',
                action: '点击应用',
              },
            ]}
          />
        </DialogFooter>
      )}
    </Dialog>
  );
}
