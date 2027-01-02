import { Button, SearchField } from '@islune/ui';
import { ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { gestures } from './gestures';
import type { SettingsSection } from './Settings';
import { storageProviders } from '../../desktop/src/pages/settings/storage-providers';
import { shortcutDefinitions, shortcutIds } from '../../desktop/src/services/shortcuts';
import { dependencies } from '../../desktop/src/pages/settings/about-links';
import { settingCopy } from '../../desktop/src/pages/settings/setting-copy';

type Entry = [section: SettingsSection, id: string, title: string, keywords?: string];

// Use the same anchors as shared settings panels, and only expose actions
// available on the phone. The search index contains no private setting values.
const entries: Entry[] = [
  ['general', 'language', settingCopy.language.title, '简体中文'],
  [
    'general',
    'restore-session',
    settingCopy.startup.title,
    '启动页面 首页 主页 默认打开 上次使用的应用',
  ],
  [
    'general',
    'retain-plugin-pages',
    settingCopy.pageCache.title,
    '保留插件页面 切换 暂存 缓存 页面缓存 内存 冻结 墓碑 10分钟 回收',
  ],
  ['appearance', 'theme', '界面主题', '浅色 深色 跟随系统 夜间'],
  ['appearance', 'accent-color', '主题色', '配色 强调色'],
  ['appearance', 'startup-animation', '开屏动画样式', '启动 转场 绚丽 粒子'],
  ['appearance', 'reduce-motion', '减少动态效果', '动画 动效'],
  ['appearance', 'reduce-transparency', '减少透明效果', '减少透明度'],
  ['appearance', 'high-contrast', '高对比度'],
  [
    'home-navigation',
    'remove-home',
    settingCopy.removeHome.title,
    '隐藏 恢复 首页 底栏 搜索 快速收集 通知中心',
  ],
  ['home-navigation', 'navigation', '导航入口', '应用 显示 隐藏 插件'],
  ['home-navigation', 'order', '排列顺序', '排序 导航 调整 应用顺序'],
  ['shortcuts', 'gestures', '启用快捷手势', '底栏 导航栏 手势 滑动'],
  ...gestures.map(([id, title]): Entry => [
    'shortcuts',
    'gesture-' + id,
    title,
    '底栏 导航栏 手势 ' + title.slice(1, 3),
  ]),
  ['shortcuts', 'keyboard', '外接键盘', '组合键 快捷键'],
  ...shortcutIds.map((id): Entry => [
    'shortcuts',
    'shortcut-' + id,
    '外接键盘 · ' + shortcutDefinitions[id].label,
    '外接键盘 组合键 快捷键',
  ]),
  ['notifications', 'system-notifications', '通知提醒', '前台 消息 推送'],
  ['notifications', 'android-channel', '系统通知', '提醒 权限 Android 通知栏'],
  ['notifications', 'exact-alarm', '准时提醒', '闹钟 权限 精确'],
  ['notifications', 'do-not-disturb', '勿扰模式', '免打扰 静音'],
  ['notifications', 'notification-pause', '临时静音', '勿扰 暂停提醒 恢复'],
  ['notifications', 'automatic-disturb', '按时段开启', '自动勿扰 工作日 重复星期'],
  ['data', 'storage-analysis', '存储分析', '空间 总体存储'],
  ['data', 'database-usage', '数据库存储', '已用页 索引 占用'],
  ['data', 'storage', '本地存储', '空间 附件 占用'],
  ['data', 'integrity', settingCopy.integrity.title, '数据库 检查 SQLite'],
  ['data', 'cache', settingCopy.clearCache.title, '清理 WebView 缓存 临时文件'],
  ['data', 'reset-user-data', '重置用户数据', '清除存储 恢复初始设置 应用信息'],
  ['data', 'orphans', settingCopy.attachments.title, '扫描遗留附件 扫描遗留文件'],
  ['data', 'export-backup', settingCopy.exportBackup.title, '导出加密备份'],
  ['data', 'restore', settingCopy.restoreBackup.title, '还原 快照'],
  ['data', 'export-key', '恢复密钥', '导出恢复密钥 恢复秘钥 根密钥'],
  ['privacy', 'privacy-password', '隐私密码', '解锁 数字密码'],
  ['privacy', 'privacy-startup-lock', '启动软件时需要输入密码', '启动锁 启动时验证密码'],
  ['privacy', 'privacy-idle-lock', '无操作时自动锁定', '闲置 超时 自动锁屏'],
  ['privacy', 'privacy-plugin-install', '安装插件时验证密码'],
  ['privacy', 'capture', '防截屏模式', '截图 防录屏 最近任务'],
  ['privacy', 'encryption', settingCopy.encryption.title, 'SQLCipher 本地数据'],
  ['privacy', 'export-recovery-key', '根秘钥', '查看根密钥 查看根秘钥 根密钥'],
  ['privacy', 'protection-passphrase', '保护口令', '密钥 秘钥'],
  ['privacy', 'import-recovery-key', '导入根秘钥', '导入根密钥'],
  [
    'sync',
    'storage-source',
    '存储源设置',
    '对象存储 S3 MinIO 云端 Bucket Endpoint 区域 凭据 连接验证 ' +
      storageProviders.map(({ id, name }) => id + ' ' + name).join(' '),
  ],
  ['sync', 'sync-enabled', '自动同步'],
  ['sync', 'sync-interval', '同步间隔（分钟）'],
  ['sync', 'sync-clone', '克隆同步配置', '设备 配对 二维码 扫码 链接'],
  ['sync', 'sync-now', '上次同步', '立即同步 冲突'],
  ['sync', 'local-backup-enabled', '自动本地备份'],
  ['sync', 'backup-interval', '本地备份间隔（小时）', '自动备份 频率'],
  ['sync', 'cloud-backup-enabled', '自动云端备份'],
  ['sync', 'cloud-backup-interval', '云端备份间隔（小时）', '自动备份 频率'],
  ['sync', 'cloud-key-backup', '云端秘钥备份', '云端密钥备份'],
  ['sync', 'backup-now', '手动备份', '立即备份'],
  ['sync', 'backup-history', '历史备份', '云端备份'],
  ['plugins', 'catalog', settingCopy.market.title, '市场 目录 官方插件 浏览'],
  [
    'plugins',
    'third-party-plugins',
    settingCopy.localPackages.title,
    '允许第三方插件 未签名 本地安装',
  ],
  ['plugins', 'catalog-plugin-updates', settingCopy.catalogUpdates.title, '目录插件更新 检查更新'],
  [
    'plugins',
    'plugin-update-check',
    settingCopy.autoUpdate.title,
    '自动检查插件更新 官方插件 版本升级',
  ],
  ['plugins', 'package', '安装插件', '安装本地插件 第三方 未签名 安装包 离线重装 恢复插件'],
  ['plugins', 'installed', '已安装插件', '已安装的插件 设置 权限 卸载 启用 停用'],
  ['update', 'version', '当前版本', '软件更新 检查更新 下载 安装包'],
  ['update', 'update-source', '更新检查源', 'GitHub'],
  ['update', 'download-source', '安装包下载源', 'GitHub'],
  ['update', 'update-channel', '接收的更新类型', '正式版 beta 版 测试版'],
  ['update', 'update-startup', '启动时检查更新', '软件版本 自动检查'],
  ['about', 'app-info', '应用信息', '星序 Islune 版本 关于'],
  ['about', 'about-project', '项目与社区', '项目主页 GitHub 仓库 源代码'],
  ['about', 'about-developer', '开发者', 'MoZhi GitHub 作者网站'],
  ['about', 'about-licenses', '开源许可', '许可协议 Apache License 2.0'],
  ['about', 'font', '界面字体', 'HarmonyOS Sans 华为 字体许可'],
  [
    'about',
    'about-dependencies',
    '使用的项目',
    '开源依赖 许可证 ' + dependencies.map(([name]) => name).join(' '),
  ],
  ['about', 'developer-options', settingCopy.developerOptions.title],
  ['about', 'releases', '发布记录', '查看所有版本'],
  ['about', 'feedback', '反馈问题', 'GitHub Issues'],
  ['developer', 'developer', settingCopy.developerMode.title, '测试包 开发签名'],
  [
    'developer',
    'startup-preview',
    settingCopy.startupPreview.title,
    '启动 转场 绚丽 粒子 预览开屏样式 预览开屏动画 预演开屏',
  ],
  ['developer', 'tour', '新手教程', '引导 重新体验 重播'],
  ['developer', 'runtime', '运行环境', 'Android Tauri SQLCipher 复制信息 WebView'],
  ['developer', 'plugin-system', '插件系统', 'Islune Plugin System 版本 运行诊断'],
];

const normalize = (term: string) => term.normalize('NFKC').trim().toLowerCase();

export function SettingsSearch({
  category,
  children,
  select,
  anchor,
  moving,
  detail,
}: {
  children: ReactNode;
  category: (section: SettingsSection) => string;
  select: (section: SettingsSection, anchor: string) => void;
  anchor?: string;
  moving: boolean;
  detail: RefObject<HTMLDivElement | null>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  // Dashboard widgets and links from shared panels use the same anchors as search.
  useEffect(() => {
    const root = detail.current;
    if (!root || !anchor || moving) return;
    let marked: HTMLElement | null = null;
    let originalTabIndex: string | null = null;
    function clear() {
      observer.disconnect();
      if (!marked) return;
      delete marked.dataset.searchHit;
      if (originalTabIndex === null) marked.removeAttribute('tabindex');
      else marked.setAttribute('tabindex', originalTabIndex);
      marked = null;
    }
    const locateRow = () => {
      const row = document.getElementById(anchor);
      if (!row || !root.contains(row) || !row.offsetHeight) return;
      observer.disconnect();
      marked = row;
      row.dataset.searchHit = '';
      row.scrollIntoView({ block: 'center', behavior: 'instant' });
      originalTabIndex = row.getAttribute('tabindex');
      row.tabIndex = -1;
      row.focus({ preventScroll: true });
    };
    const observer = new MutationObserver(locateRow);
    // Storage usage receives its target ID only after the native report arrives.
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['id'],
    });
    const timer = window.setTimeout(clear, 4500);
    locateRow();
    return () => {
      clearTimeout(timer);
      clear();
    };
  }, [detail, anchor, moving]);
  const query = normalize(text);
  const terms = query.split(/\s+/);
  const results = query
    ? entries.filter(([section, , title, keywords]) => {
        const full = normalize([category(section), title, keywords].join(' '));
        return terms.every((term) => full.includes(term));
      })
    : [];

  function clearSearch() {
    setText('');
    input.current?.blur();
  }
  useEffect(() => {
    if (!query) return;
    const back = (event: Event) => {
      if (
        !input.current?.closest('.mobile-route[data-active="true"]') ||
        input.current.closest('[inert], [hidden]')
      )
        return;
      event.preventDefault();
      clearSearch();
    };
    window.addEventListener('islune-back', back);
    return () => window.removeEventListener('islune-back', back);
  }, [query]);

  function openResult([section, id]: Entry) {
    clearSearch();
    select(section, 'setting-' + id);
  }
  return (
    <>
      <header className="mobile-page-heading">
        <h1>设置</h1>
        <SearchField
          aria-label="搜索设置"
          className="settings-search"
          value={text}
          onChange={(value) => {
            setText(value);
            input.current?.closest('.settings-directory')?.scrollTo(0, 0);
          }}
        >
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input
              ref={input}
              placeholder="搜索设置"
              maxLength={80}
              enterKeyHint="search"
              onKeyDownCapture={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Enter' && results.length === 1) {
                  event.preventDefault();
                  openResult(results[0]);
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  clearSearch();
                }
              }}
            />
            <SearchField.ClearButton aria-label="清空搜索" />
          </SearchField.Group>
        </SearchField>
      </header>
      {!query ? (
        children
      ) : (
        <nav className="mobile-setting-results" aria-label="设置搜索结果">
          <p className="mobile-secondary" role="status">
            {results.length ? results.length + ' 项匹配的设置' : '没有找到相关设置'}
          </p>
          {results.map((entry) => (
            <Button
              className="settings-result"
              variant="ghost"
              key={entry[1]}
              onClick={() => openResult(entry)}
            >
              <span>
                <strong>{entry[2]}</strong>
                <small>{category(entry[0])}</small>
              </span>
              <ChevronRight size={17} aria-hidden="true" />
            </Button>
          ))}
        </nav>
      )}
    </>
  );
}
