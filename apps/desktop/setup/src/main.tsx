import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { ArrowLeft, ArrowRight, Check, FolderOpen } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import '@islune/ui/theme.css';
import brand from '../../src/brand.svg?raw';
import { displayDesktopVersion } from '../../src/services/desktop-version';
import './setup.css';

type Step = 'welcome' | 'options' | 'progress';
type Mode = 'install' | 'upgrade' | 'uninstall';
type Progress = { value: number; detail: string };
type SetupInfo = {
  mode: Mode;
  version: string;
  installDirectory: string;
  dataDirectory: string;
  fixedInstallDirectory: boolean;
  fixedDataDirectory: boolean;
  separator: string;
};

const logo = new DOMParser().parseFromString(brand, 'image/svg+xml');
const svgUrl = (source: string) => `data:image/svg+xml,${encodeURIComponent(source)}`;
const logoSvg = (art: string, viewBox: string) =>
  svgUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${logo.querySelector('defs')!.outerHTML}${art}</svg>`,
  );
const mark = logoSvg(logo.querySelector('g[mask]')!.outerHTML, '128 128 768 768');
const logoGlow = logoSvg(
  Array.from(logo.querySelectorAll('g[filter], ellipse[filter]'), (layer) => layer.outerHTML).join(
    '',
  ),
  '0 0 1024 1024',
);

function useGlowOrbit(orbit: React.RefObject<HTMLImageElement | null>, docked: boolean) {
  useLayoutEffect(() => {
    const element = orbit.current;
    if (!element) return;

    let animation: Animation | undefined;
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    const retarget = () => {
      const transform = getComputedStyle(element).transform;
      const matrix = new DOMMatrixReadOnly(transform === 'none' ? undefined : transform);
      const angle = (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI;
      animation?.cancel();
      if (preference.matches) {
        element.style.transform = '';
        return;
      }
      animation = element.animate(
        [
          { transform: `rotate(${angle}deg)` },
          { transform: `rotate(${docked ? 0 : angle + 360}deg)` },
        ],
        docked
          ? { duration: 300, easing: 'cubic-bezier(0.77, 0, 0.175, 1)', fill: 'both' }
          : { duration: 32_000, iterations: Infinity },
      );
    };
    retarget();
    preference.addEventListener('change', retarget);
    return () => {
      element.style.transform = getComputedStyle(element).transform;
      animation?.cancel();
      preference.removeEventListener('change', retarget);
    };
  }, [orbit, docked]);
}

function cleanEnd(path: string) {
  return path.trim().replace(/[/\\]+$/, '');
}

function suggestedData(parent: string, install: string, separator: string) {
  const base = cleanEnd(parent);
  const comparable = (path: string) =>
    separator === '\\' ? path.replaceAll('/', '\\').toLowerCase() : path;
  const leaf = comparable(base) === comparable(cleanEnd(install)) ? 'data' : 'Islune Data';
  return `${base}${separator}${leaf}`;
}

function Panel({ active, children, name }: { active: boolean; children: ReactNode; name: string }) {
  return (
    <section
      className={`panel panel-${name}`}
      data-active={active}
      inert={!active}
      aria-hidden={!active}
    >
      {children}
    </section>
  );
}

function PathField({
  label,
  value,
  fixed = false,
  onChange,
  onPick,
}: {
  label: string;
  value: string;
  fixed?: boolean;
  onChange: (value: string) => void;
  onPick: () => void;
}) {
  return (
    <div className="path-field" data-fixed={fixed}>
      <label>
        <span>{label}</span>
        <input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          readOnly={fixed}
          title={fixed ? value : undefined}
          spellCheck={false}
          required
        />
      </label>
      {!fixed && (
        <button
          className="button browse"
          type="button"
          onClick={onPick}
          aria-label={`浏览${label}`}
        >
          <FolderOpen size={17} aria-hidden="true" />
          浏览
        </button>
      )}
    </div>
  );
}

function Odometer({ value }: { value: number }) {
  return (
    <span className="odometer" aria-hidden="true">
      {String(value)
        .split('')
        .map((digit, index, digits) => (
          <span className="digit" key={digits.length - index}>
            <span
              className="digit-track"
              style={{ transform: `translateY(-${Number(digit) * 10}%)` }}
            >
              {Array.from({ length: 10 }, (_, number) => (
                <span key={number}>{number}</span>
              ))}
            </span>
          </span>
        ))}
      <span className="percent">%</span>
    </span>
  );
}

function Setup() {
  const [info, setInfo] = useState<SetupInfo>();
  const [step, setStep] = useState<Step>('welcome');
  const [installPath, setInstallPath] = useState('');
  const [dataPath, setDataPath] = useState('');
  const [dataParent, setDataParent] = useState<string | null>(null);
  const [autoData, setAutoData] = useState(true);
  const [progress, setProgress] = useState<Progress>({ value: 0, detail: '' });
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState('');
  const orbit = useRef<HTMLImageElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLHeadingElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const active = useRef(false);
  const pendingStart = useRef<number | null>(null);

  const uninstall = info?.mode === 'uninstall';
  const upgrade = info?.mode === 'upgrade';
  const upgradeComplete = upgrade && finished;
  const verb = uninstall ? '卸载' : upgrade ? '升级' : '安装';
  const docked = step !== 'welcome';
  const canGoBack = docked && !busy && !finished;
  useGlowOrbit(orbit, docked);

  useLayoutEffect(() => {
    const layout = stage.current;
    const panel = layout?.querySelector('.panel[data-active="true"]');
    if (!layout || !(panel instanceof HTMLElement)) return;
    const center = () => {
      const height = layout.offsetHeight + panel.offsetHeight;
      layout.parentElement?.style.setProperty('--stage-offset', `${-height / 2}px`);
    };
    const observer = new ResizeObserver(center);
    observer.observe(layout);
    observer.observe(panel);
    center();
    return () => observer.disconnect();
  }, [step]);

  useEffect(() => {
    void invoke<SetupInfo>('setup_info')
      .then((value) => {
        setInfo(value);
        setInstallPath(value.installDirectory);
        setDataPath(value.dataDirectory);
        setAutoData(
          value.dataDirectory ===
            suggestedData(value.installDirectory, value.installDirectory, value.separator),
        );
      })
      .catch((reason) => setError(String(reason)));
    const subscription = listen<Progress>('setup-progress', ({ payload }) => setProgress(payload));
    return () => {
      if (pendingStart.current !== null) window.clearTimeout(pendingStart.current);
      void subscription.then((unlisten) => unlisten());
    };
  }, []);

  function goBack() {
    if (!canGoBack || (active.current && pendingStart.current === null)) return;
    if (pendingStart.current !== null) {
      window.clearTimeout(pendingStart.current);
      pendingStart.current = null;
      active.current = false;
    }
    setError('');
    if (step === 'progress') {
      setStep('options');
      back.current?.focus();
    } else {
      setStep('welcome');
      requestAnimationFrame(() => primary.current?.focus());
    }
  }

  function openOptions() {
    setStep('options');
    requestAnimationFrame(() => back.current?.focus());
  }

  function updateInstall(value: string) {
    setInstallPath(value);
    if (autoData && info) setDataPath(suggestedData(dataParent ?? value, value, info.separator));
  }

  async function browse(data: boolean) {
    if (!info || (data ? info.fixedDataDirectory : info.fixedInstallDirectory)) return;
    try {
      const selected = await invoke<string | null>('pick_directory', {
        path: data ? (dataParent ?? (autoData ? installPath : dataPath)) : installPath,
        data,
      });
      if (!selected) return;
      if (data) {
        if (cleanEnd(selected) === cleanEnd(dataPath)) return;
        setDataParent(selected);
        setAutoData(true);
        setDataPath(suggestedData(selected, installPath, info.separator));
      } else {
        updateInstall(selected);
      }
    } catch (reason) {
      setError(String(reason));
    }
  }

  function start() {
    if (active.current) return;
    active.current = true;
    setError('');
    setProgress({ value: 0, detail: `正在准备${verb}` });
    setStep('progress');
    requestAnimationFrame(() => status.current?.focus());
    // Keep the page transition reversible until the file operation starts.
    pendingStart.current = window.setTimeout(() => {
      pendingStart.current = null;
      setBusy(true);
      void runOperation();
    }, 190);
  }

  async function runOperation() {
    try {
      await invoke('run_setup', { installPath, dataPath });
      setProgress({ value: 100, detail: '' });
      setFinished(true);
      requestAnimationFrame(() => close.current?.focus());
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
      active.current = false;
    }
  }

  async function exit(launch = false) {
    try {
      await invoke('finish_setup', { launch });
    } catch (reason) {
      setError(String(reason));
    }
  }

  return (
    <main
      className="setup"
      data-docked={docked}
      data-ready={Boolean(info)}
      data-step={step}
      data-upgrade-complete={upgradeComplete}
    >
      <div className="stage" ref={stage}>
        <div className="ambient" aria-hidden="true">
          <img className="ambient-orbit" src={logoGlow} alt="" ref={orbit} />
        </div>
        <header className="hero">
          <div className="lockup">
            <div className="logo">
              <img src={mark} alt="" />
            </div>
            <div className="brand-window">
              <h1 className="brand">
                <span lang="en">Islune</span>
              </h1>
            </div>
          </div>
          {info && <p className="version">版本 {displayDesktopVersion(info.version)}</p>}
        </header>
        <div className="content">
          <div className="divider" aria-hidden="true" />
          <Panel name="welcome" active={step === 'welcome'}>
            {info && (
              <button ref={primary} className="button primary hero-action" onClick={openOptions}>
                {verb}
                <ArrowRight size={19} aria-hidden="true" />
              </button>
            )}
            {error && step === 'welcome' && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </Panel>
          <Panel name="options" active={step === 'options'}>
            {uninstall ? (
              <>
                <h2>要卸载 Islune 吗？</h2>
                <p className="retention">
                  感谢你用 Islune
                  整理日常。卸载后，你的数据库、附件和备份会保留，重新安装后可以继续使用。
                </p>
                <div className="actions">
                  <button className="button" onClick={goBack}>
                    保留 Islune
                  </button>
                  <button className="button danger" onClick={() => void start()}>
                    确认卸载
                    <ArrowRight size={17} aria-hidden="true" />
                  </button>
                </div>
              </>
            ) : (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void start();
                }}
              >
                {upgrade && (
                  <p className="upgrade-path-note">已检测到本机的 Islune，请核对以下目录。</p>
                )}
                <PathField
                  label={upgrade ? '现有程序目录' : '程序安装目录'}
                  value={installPath}
                  fixed={info?.fixedInstallDirectory}
                  onChange={updateInstall}
                  onPick={() => void browse(false)}
                />
                <PathField
                  label={upgrade ? '现有数据目录' : '程序数据目录'}
                  value={dataPath}
                  fixed={info?.fixedDataDirectory}
                  onChange={(value) => {
                    setAutoData(false);
                    setDataPath(value);
                  }}
                  onPick={() => void browse(true)}
                />
                {error && step === 'options' && (
                  <p className="error" role="alert">
                    {error}
                  </p>
                )}
                <div className="actions">
                  <button className="button primary" type="submit">
                    继续{verb}
                    <ArrowRight size={17} aria-hidden="true" />
                  </button>
                </div>
              </form>
            )}
          </Panel>
          <Panel name="progress" active={step === 'progress'}>
            <div className="progress-heading">
              <h2 ref={status} tabIndex={-1} aria-live="polite">
                {finished && <Check size={20} aria-hidden="true" />}
                {finished ? `${verb}成功` : error ? `${verb}未完成` : `正在${verb} Islune`}
              </h2>
              <Odometer value={progress.value} />
            </div>
            <div
              className="progress-track"
              role="progressbar"
              aria-label={`${verb}进度`}
              aria-valuenow={progress.value}
            >
              <span style={{ transform: `scaleX(${progress.value / 100})` }} />
            </div>
            {step === 'progress' && error ? (
              <p className="error" role="alert">
                {error}
              </p>
            ) : !upgradeComplete ? (
              <p className="progress-detail">
                {finished
                  ? uninstall
                    ? '程序已移除，你的数据已保留。'
                    : 'Islune 已准备就绪。'
                  : progress.detail}
              </p>
            ) : null}
            <div className="actions result" data-visible={finished || (Boolean(error) && !busy)}>
              <button className="button" ref={close} disabled={busy} onClick={() => void exit()}>
                关闭{verb}程序
              </button>
              {!finished && (
                <button className="button" disabled={busy} onClick={goBack}>
                  返回上一步
                </button>
              )}
              {finished && !uninstall && (
                <button className="button primary" onClick={() => void exit(true)}>
                  打开 Islune
                  <ArrowRight size={17} aria-hidden="true" />
                </button>
              )}
            </div>
          </Panel>
        </div>
      </div>
      <button
        className="button back"
        type="button"
        aria-label="上一步"
        title="上一步"
        disabled={!canGoBack}
        onClick={goBack}
        ref={back}
      >
        <ArrowLeft size={20} aria-hidden="true" />
      </button>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Setup />);
