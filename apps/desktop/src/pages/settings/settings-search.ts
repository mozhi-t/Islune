import { settingsSections, type SettingsSection } from '../../services/settings-sections';
import { shortcutDefinitions, shortcutIds } from '../../services/shortcuts';
import { storageProviders } from './storage-providers';
import { settingCopy } from './setting-copy';

type SearchEntry = [
  id: string,
  title: string,
  keywords?: string,
  requiresMica?: boolean,
  subpage?: 'developer',
];

const entries: Record<SettingsSection, SearchEntry[]> = {
  general: [
    ['language', settingCopy.language.title, '简体中文 地区'],
    ['close-to-tray', '关闭 Islune 的方式', '询问 直接关闭 后台 隐藏 托盘 退出'],
    ['restore-session', settingCopy.startup.title, '恢复页面 上次打开 默认页面 会话'],
    ['autostart', '开机自启', '系统登录 自动运行 自动启动'],
    ['preload-plugins', '预加载插件数据', '启动 加速 预读取 后台 缓存 内存 性能'],
    [
      'retain-plugin-pages',
      settingCopy.pageCache.title,
      '保留插件页面 切换 暂存 缓存 内存 冻结 墓碑 10分钟 回收',
    ],
    ['gpu-acceleration', '启用 GPU 硬件加速渲染', '显卡 软件渲染 硬件加速 重启'],
    ['remember-window-position', '记住窗口位置', '恢复位置 坐标 显示器'],
    ['remember-window-size', '记住窗口大小', '恢复尺寸 最大化 宽度 高度'],
    ['always-on-top', '窗口置顶', '总在最前 始终置顶'],
  ],
  appearance: [
    ['theme', '界面主题', '外观 背景 浅色 深色 跟随系统'],
    ['accent-color', '主题色', '强调色 点缀色 自定义颜色 配色'],
    ['startup-animation', '开屏动画样式', '启动 转场 绚丽 粒子'],
    ['mica', '启用 Windows 云母材质', 'Mica 壁纸 侧边栏 标题栏 着色'],
    ['mica-tint', '着色程度', '云母 Mica 壁纸 色彩 显示强度', true],
    ['reduce-motion', '减少动态效果', '动效 动画 辅助功能'],
    ['reduce-transparency', '减少透明效果', '实色 辅助功能'],
    ['high-contrast', '高对比度', '对比 辅助功能'],
  ],
  'home-navigation': [
    [
      'remove-home',
      settingCopy.removeHome.title,
      '隐藏 移除 首页 侧边栏 左侧导航栏 跳过 精简 布局',
    ],
    ['expand-dashboard', '扩展主页摆放范围', '滚动 高度 行 无限 扩展 首页 组件 拖拽 布局'],
  ],
  shortcuts: shortcutIds.map((id): SearchEntry => [
    `shortcut-${id}`,
    shortcutDefinitions[id].label,
    shortcutDefinitions[id].global ? '快捷键 修改 热键 全局 后台' : '快捷键 修改 热键',
  ]),
  notifications: [
    ['system-notifications', '通知提醒', '系统通知 提醒 消息 推送 日程 订阅 插件'],
    ['notification-channel', '通知渠道', '应用样式 Windows 通知 右下角 桌面提醒'],
    ['do-not-disturb', '勿扰模式', '静音 暂缓 提醒 通知'],
    ['notification-pause', '临时静音', '暂停所有通知 暂停提醒 自定义 时长 倒计时 恢复'],
    ['automatic-disturb', '按时段开启', '自动勿扰 工作日 重复星期 开始时间 结束时间'],
  ],
  data: [
    ['storage-analysis', '存储分析', '总体存储 空间 文件大小 缓存 目录 附件 图表'],
    ['database-usage', '数据库存储', '数据库大小 容量 SQLite 表 索引 插件占用'],
    ['data-directory', '数据目录', '本地存储 文件 打开目录 数据库位置'],
    ['move-data-directory', '更改数据存储目录', '本地存储 更换 移动 迁移 文件夹 数据库位置'],
    ['reset-user-data', '重置用户数据', '本地存储 清除 删除 初始设置 数据库'],
    ['integrity', settingCopy.integrity.title, '数据库 SQLite 维护'],
    ['clear-cache', settingCopy.clearCache.title, '维护 删除 空间'],
    ['clean-attachments', settingCopy.attachments.title, '扫描 文件 清理 空间'],
    ['export-backup', settingCopy.exportBackup.title, '下载 数据 备份 导出'],
    ['restore-backup', settingCopy.restoreBackup.title, '导入 数据 备份 恢复'],
  ],
  privacy: [
    ['capture-protection', '防截屏模式', '隐私 截图 截屏 录屏 Windows 窗口'],
    ['privacy-password', '隐私密码', '数字 PIN 设置 解锁 密码'],
    ['privacy-startup-lock', '启动软件时需要输入密码', '打开 启动 重启 解锁 密码'],
    ['privacy-idle-lock', '无操作时自动锁定', '空闲 闲置 超时 分钟 锁屏 自定义'],
    ['privacy-plugin-install', '安装插件时验证密码', '插件 安装 导入 验证 密码'],
    ['database-encryption', settingCopy.encryption.title, '数据安全 SQLite SQLCipher 解密 明文'],
    [
      'export-recovery-key',
      '根秘钥',
      '秘钥管理 密钥管理 查看秘钥 查看密钥 复制 导出 解密 备份 根密钥 恢复密钥 恢复秘钥',
    ],
    ['import-recovery-key', '导入根秘钥', '解密 备份 还原 导入密钥'],
    [
      'protection-passphrase',
      '保护口令',
      '设置口令 修改口令 删除口令 修改保护口令 删除保护口令 恢复口令 根密钥 根秘钥',
    ],
  ],
  sync: [
    [
      'storage-source',
      '存储源设置',
      `对象存储 存储厂商 S3 AWS 驱动 Endpoint 服务器地址 Region 区域 Bucket 存储桶 空间 Path-style 路径式 Access Key Secret Key 访问凭据 账号 密钥 保存配置 测试连接 验证配置 ${storageProviders.map(({ id, name }) => `${id} ${name}`).join(' ')}`,
    ],
    ['sync-enabled', '自动同步', '自动任务 同步设置 多设备 云端'],
    ['sync-interval', '同步间隔（分钟）', '自动任务 同步设置 频率 周期'],
    [
      'sync-clone',
      '克隆同步配置',
      '快速配置同步 换机 新设备 源设备 扫码 二维码 同步链接 配对 授权',
    ],
    ['sync-now', '上次同步', '立即同步 手动 云端'],
    [
      'cloud-key-backup',
      '云端秘钥备份',
      '云端密钥备份 云端保存秘钥 云端保存密钥 根秘钥 保护口令 存储源',
    ],
    ['local-backup-enabled', '自动本地备份', '自动备份 自动任务 备份设置 快照 本机'],
    ['backup-interval', '本地备份间隔（小时）', '自动任务 备份设置 频率 周期'],
    ['cloud-backup-enabled', '自动云端备份', '自动备份 自动任务 备份设置 快照 S3'],
    ['cloud-backup-interval', '云端备份间隔（小时）', '自动任务 备份设置 频率 周期'],
    ['backup-now', '手动备份', '立即备份 手动 上次备份 本地备份 云端备份 快照'],
    ['backup-history', '历史备份', '本地 云端 恢复'],
  ],
  plugins: [
    ['plugin-market', settingCopy.market.title, '浏览 目录插件 本地插件包 第三方插件'],
    ['third-party-plugins', settingCopy.localPackages.title, '授权 导入'],
    ['plugin-update-check', settingCopy.autoUpdate.title, '检查 版本'],
    ['catalog-plugin-updates', settingCopy.catalogUpdates.title, '目录插件更新 检查更新 发布 版本'],
    ['installed-plugins', '已安装插件', '插件设置 权限 授权 管理 卸载'],
  ],
  update: [
    ['software-update-check', '检查更新', '当前版本 版本号 安装包'],
    ['software-update-check-source', '更新检查源', 'GitHub Releases'],
    ['software-update-download-source', '安装包下载源', 'GitHub Releases'],
    ['software-update-channel', '接收的更新类型', '正式版 测试版 Beta'],
    ['software-update-auto-download', '自动下载安装包', '后台 软件升级'],
    ['software-update-install-on-exit', '退出时安装更新', '关闭 软件升级'],
  ],
  about: [
    ['app-info', '应用信息', '版本 Islune'],
    ['about-developer', '开发者', 'MoZhi GitHub 作者 网站'],
    ['about-project', '项目与社区', '源码 仓库 GitHub'],
    ['about-licenses', '开源许可', '项目 许可证 Apache License 2.0 Apache-2.0'],
    ['about-dependencies', '使用的项目', '开源 第三方 依赖 许可证'],
    ['font', '界面字体', 'HarmonyOS Sans 华为'],
    ['developer-options', settingCopy.developerOptions.title, '开发 调试 测试'],
    [
      'developer-mode',
      settingCopy.developerMode.title,
      '开发者选项 官方插件 签名 开发密钥 验签',
      false,
      'developer',
    ],
    [
      'preview-transitions',
      '仅预演设置动效',
      '开发者选项 动画 粒子 模拟 迁移 重置 存储源 验证',
      false,
      'developer',
    ],
    [
      'preview-startup',
      settingCopy.startupPreview.title,
      '开发者选项 预演 启动 微光 转场 加载',
      false,
      'developer',
    ],
    [
      'preview-onboarding',
      '初始化引导与新手教程',
      '开发者选项 预演引导 预演教程 首次运行 新手引导 入门',
      false,
      'developer',
    ],
    [
      'preview-sync-clone',
      '预演克隆同步配置',
      '开发者选项 模拟 动画 配对 倒计时 换机',
      false,
      'developer',
    ],
    [
      'preview-storage-verification',
      '存储源验证',
      '开发者选项 预演 模拟 密钥 同步',
      false,
      'developer',
    ],
    ['notification-test', '通知测试', '开发者选项 临时 长期 发送 延迟 托盘', false, 'developer'],
    ['copy-runtime', '运行环境', '开发者选项 诊断 版本 WebView', false, 'developer'],
    [
      'plugin-system',
      '插件系统',
      '开发者选项 Islune Plugin System 版本 运行诊断',
      false,
      'developer',
    ],
    [
      'preview-plugin-updates',
      '预演插件更新',
      '开发者选项 模拟 下载 安装 重启',
      false,
      'developer',
    ],
  ],
};

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().trim();

const createIndex = (navigationTools: readonly (readonly [string, string])[]) =>
  settingsSections.flatMap(([section, category]) =>
    (section === 'home-navigation'
      ? [
          ...entries[section],
          ...navigationTools.flatMap(([path, title]): SearchEntry[] => [
            [`show-${path.slice(1)}`, `显示${title}`, '隐藏 侧边栏 左侧导航栏 导航入口'],
            [
              `order-${path.slice(1)}`,
              `调整${title}顺序`,
              '排列 上移 下移 侧边栏 左侧导航栏 导航入口',
            ],
          ]),
        ]
      : entries[section]
    ).map(([id, title, keywords, requiresMica, subpage]) => ({
      id: `setting-${id}`,
      section,
      category: subpage === 'developer' ? `${category} › 开发者选项` : category,
      title,
      requiresMica,
      subpage,
      name: normalize(title),
      terms: normalize(`${title} ${keywords ?? ''} ${category}`),
    })),
  );

const searchIndex = createIndex([]);
export type SettingsSearchResult = (typeof searchIndex)[number];

export function findSettings(
  query: string,
  micaAvailable: boolean,
  navigationTools: readonly (readonly [string, string])[] = [],
): SettingsSearchResult[] {
  const term = normalize(query);
  if (!term) return [];
  const words = term.split(/\s+/);
  return (navigationTools.length ? createIndex(navigationTools) : searchIndex)
    .filter(
      (entry) =>
        (!entry.requiresMica || micaAvailable) && words.every((word) => entry.terms.includes(word)),
    )
    .map((entry) => ({
      entry,
      score:
        entry.name === term
          ? 0
          : entry.name.startsWith(term)
            ? 1
            : entry.name.includes(term)
              ? 2
              : 3,
    }))
    .sort((a, b) => a.score - b.score)
    .map(({ entry }) => entry);
}
