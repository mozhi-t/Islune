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
import {
  author,
  authorSite,
  repository,
  projectLicense,
  fontLicense,
  dependencies,
} from './about-links';

const githubAvatar = `${author}.png?size=96`;
export const developerAvatarQueryKey = ['about', 'developer-avatar'] as const;
const avatarRefreshInterval = 5 * 60_000;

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
  const native = isTauri();
  const { data: cached } = useQuery({
    queryKey: [...developerAvatarQueryKey, 'cache'],
    queryFn: () => call<string | null>('developer_avatar', { refresh: false }),
    enabled: native,
    networkMode: 'always',
    retry: false,
  });
  const { data: latest } = useQuery({
    queryKey: [...developerAvatarQueryKey, 'refresh'],
    queryFn: () => call<string | null>('developer_avatar', { refresh: true }),
    enabled: native,
    refetchInterval: avatarRefreshInterval,
    retry: false,
  });
  const src = native ? (latest ?? cached ?? undefined) : githubAvatar;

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
  const { data: version = appConfig.version } = useQuery({
    queryKey: ['about', 'app-version'],
    queryFn: () => getVersion().catch(() => appConfig.version),
    enabled: isTauri(),
    staleTime: Infinity,
  });

  return <AboutContent version={displayDesktopVersion(version)} />;
}

export function AboutContent({ version, mobile = false }: { version: string; mobile?: boolean }) {
  const reducedMotion = useReducedUiMotion();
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
            版本 {version}
          </p>
        </div>
      </SettingGroup>

      <SettingGroup id="setting-about-developer" title="开发者" padded>
        <div className="about-developer">
          <DeveloperAvatar />
          <strong>MoZhi</strong>
          <div className="about-developer-actions">
            <Button
              variant="outline"
              aria-label="GitHub"
              isIconOnly={mobile}
              onClick={() => openAboutLink(author)}
            >
              <span className="about-github-mark" aria-hidden="true" />
              {!mobile && 'GitHub'}
            </Button>
            <Button
              variant="outline"
              aria-label="作者网站"
              isIconOnly={mobile}
              onClick={() => openAboutLink(authorSite)}
            >
              <Globe size={mobile ? 19 : 16} aria-hidden="true" />
              {!mobile && '作者网站'}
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
