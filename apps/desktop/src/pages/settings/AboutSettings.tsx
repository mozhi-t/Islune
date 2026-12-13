import { toast } from '../../services/feedback';
import { useQuery } from '@tanstack/react-query';
import { getVersion } from '@tauri-apps/api/app';
import { isTauri } from '@tauri-apps/api/core';
import { Avatar, Button, SettingGroup, useReducedUiMotion } from '@islune/ui';
import { ExternalLink, FileText, Globe, UserRound } from 'lucide-react';
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import '@islune/ui/recipes/pages-settings-about.css';
import appConfig from '../../../src-tauri/tauri.conf.json';
import brandIcon from '../../brand.svg';
import { call } from '../../services/core';
import { displayDesktopVersion } from '../../services/desktop-version';
import darkBrandIcon from './about-brand-dark.svg';

const author = 'https://github.com/mozhi-t';
const githubAvatar = `${author}.png?size=96`;
const authorSite = 'http://blog.mozhix.top/';
const repository = 'https://github.com/mozhi-t/Islune';
const projectLicense = 'https://www.apache.org/licenses/LICENSE-2.0';
const fontLicense =
  'https://developer.huawei.com/consumer/cn/doc/doccenter-ux-design/font-0000001828772001';

export const developerAvatarQueryKey = ['about', 'developer-avatar'] as const;
const avatarRefreshInterval = 5 * 60_000;

const dependencies = [
  ['Tauri', 'MIT / Apache-2.0', 'https://github.com/tauri-apps/tauri'],
  ['React', 'MIT', 'https://github.com/facebook/react'],
  ['HeroUI', 'MIT', 'https://github.com/heroui-inc/heroui'],
  ['Motion', 'MIT', 'https://github.com/motiondivision/motion'],
  ['Lucide', 'ISC', 'https://github.com/lucide-icons/lucide'],
  ['Tiptap', 'MIT', 'https://github.com/ueberdosis/tiptap'],
  ['Excalidraw', 'MIT', 'https://github.com/excalidraw/excalidraw'],
  ['Recharts', 'MIT', 'https://github.com/recharts/recharts'],
  ['SQLCipher', 'BSD-3-Clause', 'https://github.com/sqlcipher/sqlcipher'],
  ['OpenSSL', 'Apache-2.0', 'https://github.com/openssl/openssl'],
  ['AndroidLiquidGlass', 'Apache-2.0', 'https://github.com/Kyant0/AndroidLiquidGlass'],
  ['Octicons', 'MIT', 'https://github.com/primer/octicons'],
] as const;

function openAboutLink(url: string) {
  if (isTauri()) {
    void call('external_open', { url }).catch((error: Error) => toast.danger(error.message));
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

function AboutLink({
  id,
  url,
  className,
  children,
}: {
  id?: string;
  url: string;
  className: string;
  children: ReactNode;
}) {
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    if (!isTauri()) return;
    event.preventDefault();
    openAboutLink(url);
  }

  return (
    <a
      id={id}
      href={url}
      className={className}
      target="_blank"
      rel="noreferrer"
      onClick={handleClick}
    >
      {children}
    </a>
  );
}

function AboutCardLine({ text, reducedMotion }: { text: string; reducedMotion: boolean }) {
  const viewport = useRef<HTMLSpanElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(false);

  useEffect(() => {
    const frame = viewport.current;
    const content = label.current;
    if (!frame || !content) return;
    const measure = () =>
      setOverflow(content.getBoundingClientRect().width > frame.getBoundingClientRect().width);
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(content);
    measure();
    return () => observer.disconnect();
  }, [text]);

  return (
    <span
      ref={viewport}
      className="about-card-line"
      data-overflow={overflow ? '' : undefined}
      title={overflow && reducedMotion ? text : undefined}
    >
      <span className="about-card-track">
        <span ref={label}>{text}</span>
        {overflow && <span aria-hidden="true">{text}</span>}
      </span>
    </span>
  );
}

function AboutLicenseCard({
  name,
  license,
  url,
  id,
  website = false,
  reducedMotion,
}: {
  name: string;
  license: string;
  url: string;
  id?: string;
  website?: boolean;
  reducedMotion: boolean;
}) {
  const [hovered, setHovered] = useState(false);

  return (
    <li
      id={id}
      data-hovered={hovered ? '' : undefined}
      onPointerEnter={(event) => setHovered(event.pointerType === 'mouse')}
      onPointerLeave={() => setHovered(false)}
    >
      <AboutLink url={url} className="about-license-link">
        {website ? (
          <Globe size={16} aria-hidden="true" />
        ) : (
          <span className="about-github-mark" aria-hidden="true" />
        )}
        <span className="about-link-label">
          <strong>
            <AboutCardLine text={name} reducedMotion={reducedMotion} />
          </strong>
          <small>
            <AboutCardLine text={license} reducedMotion={reducedMotion} />
          </small>
        </span>
        <ExternalLink size={14} aria-hidden="true" />
      </AboutLink>
    </li>
  );
}

function DeveloperAvatar() {
  const desktop = isTauri();
  const { data: cached } = useQuery({
    queryKey: [...developerAvatarQueryKey, 'cache'],
    queryFn: () => call<string | null>('developer_avatar', { refresh: false }),
    enabled: desktop,
    networkMode: 'always',
    retry: false,
  });
  const { data: latest } = useQuery({
    queryKey: [...developerAvatarQueryKey, 'refresh'],
    queryFn: () => call<string | null>('developer_avatar', { refresh: true }),
    enabled: desktop,
    refetchInterval: avatarRefreshInterval,
    retry: false,
  });
  const src = desktop ? (latest ?? cached ?? undefined) : githubAvatar;

  return (
    <Avatar className="about-avatar" size="lg" aria-hidden="true">
      {src && <Avatar.Image src={src} alt="" referrerPolicy="no-referrer" />}
      <Avatar.Fallback>
        <UserRound size={22} aria-hidden="true" />
      </Avatar.Fallback>
    </Avatar>
  );
}

export function AboutSettings() {
  const reducedMotion = useReducedUiMotion();
  const { data: version = appConfig.version } = useQuery({
    queryKey: ['about', 'app-version'],
    queryFn: () => getVersion().catch(() => appConfig.version),
    enabled: isTauri(),
    staleTime: Infinity,
  });

  return (
    <>
      <SettingGroup id="setting-app-info" title="应用信息" padded>
        <div className="about-hero" data-motion={reducedMotion ? 'reduced' : 'full'}>
          <div className="about-lockup">
            <span className="about-mark" data-settings-snapshot-motion>
              <img className="about-mark-light" src={brandIcon} width={96} height={96} alt="" />
              <img className="about-mark-dark" src={darkBrandIcon} width={96} height={96} alt="" />
            </span>
            <div className="about-name-window">
              <div className="about-name" data-settings-snapshot-motion>
                <strong lang="en">Islune</strong>
                <span>星序</span>
              </div>
            </div>
          </div>
          <p className="about-slogan" data-settings-snapshot-motion>
            用插件，打造一款属于自己的All in One 软件
          </p>
          <p className="about-version" data-settings-snapshot-motion>
            版本 {displayDesktopVersion(version)}
          </p>
        </div>
      </SettingGroup>

      <SettingGroup id="setting-about-developer" title="开发者" padded>
        <div className="about-developer">
          <DeveloperAvatar />
          <strong>MoZhi</strong>
          <div className="about-developer-actions">
            <Button variant="outline" onClick={() => openAboutLink(author)}>
              <span className="about-github-mark" aria-hidden="true" />
              GitHub
            </Button>
            <Button variant="outline" onClick={() => openAboutLink(authorSite)}>
              <Globe size={16} aria-hidden="true" />
              作者网站
            </Button>
          </div>
        </div>
      </SettingGroup>

      <SettingGroup id="setting-about-project" title="项目与社区" padded>
        <div className="about-project-links">
          <AboutLink url={repository} className="about-project-link">
            <span className="about-link-icon">
              <span className="about-github-mark" aria-hidden="true" />
            </span>
            <span className="about-link-label">
              <strong>源代码</strong>
              <small>mozhi-t/Islune</small>
            </span>
            <ExternalLink size={16} aria-hidden="true" />
          </AboutLink>
          <AboutLink
            id="setting-about-licenses"
            url={projectLicense}
            className="about-project-link"
          >
            <span className="about-link-icon">
              <FileText size={19} aria-hidden="true" />
            </span>
            <span className="about-link-label">
              <strong>开源许可</strong>
              <small>Apache License 2.0</small>
            </span>
            <ExternalLink size={16} aria-hidden="true" />
          </AboutLink>
        </div>
      </SettingGroup>

      <SettingGroup id="setting-about-dependencies" title="使用的项目" padded>
        <ul className="about-license-list" data-motion={reducedMotion ? 'reduced' : 'full'}>
          {dependencies.map(([name, license, url]) => (
            <AboutLicenseCard
              key={name}
              name={name}
              license={license}
              url={url}
              reducedMotion={reducedMotion}
            />
          ))}
          <AboutLicenseCard
            id="setting-font"
            name="HarmonyOS Sans"
            license="界面字体 · 华为字体许可"
            url={fontLicense}
            reducedMotion={reducedMotion}
            website
          />
        </ul>
      </SettingGroup>
    </>
  );
}
