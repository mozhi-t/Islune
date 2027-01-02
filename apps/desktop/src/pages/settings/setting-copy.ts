// The two shells use different controls and routes, but share user-facing names.
export const settingCopy = {
  language: { title: '界面语言', description: '当前提供简体中文界面' },
  startup: { title: '启动时打开', description: '选择启动后的首屏' },
  pageCache: {
    title: '插件页面缓存',
    description: '切换插件时暂存页面，返回时可从上次的位置继续操作',
  },
  removeHome: {
    title: '移除主页',
    description: '隐藏主页入口并在启动时跳过主页，保留已保存的布局',
  },
  integrity: {
    title: '数据完整性检查',
    description: '检查本地数据是否完整、关联是否有效',
  },
  clearCache: {
    title: '清理缓存',
    description: '释放缓存空间，保留个人数据和附件',
  },
  attachments: {
    title: '清理遗留附件',
    description: '扫描不再使用的附件，保留回收站和历史备份所需的文件',
  },
  exportBackup: {
    title: '导出完整加密备份',
    description: '备份数据库、附件、主页布局和插件结构。插件专属文件需单独备份',
  },
  restoreBackup: {
    title: '恢复备份',
    description: '先保存当前数据的安全快照，再用对应的密钥恢复备份',
  },
  encryption: {
    title: '本地数据库加密',
    description: '加密本机数据库，防止直接读取其中的记录',
  },
  market: { title: '插件市场', description: '浏览可安装的插件和本地安装包' },
  localPackages: {
    title: '允许安装本地插件包',
    description: '允许从本地安装插件、从离线缓存恢复插件，并检查第三方签名源的更新',
  },
  autoUpdate: {
    title: '自动检测插件更新',
    description: '定期检查已安装的插件是否有新版本',
  },
  catalogUpdates: {
    title: '手动更新插件',
    description: '查看插件市场提供的新版本',
  },
  developerOptions: {
    title: '开发者选项',
    description: '管理开发者模式、预演开屏动画和查看运行环境',
  },
  startupPreview: { title: '开屏动画', description: '预演外观设置中选定的开屏动画。' },
  developerMode: {
    title: '开发者模式',
    description: '允许使用开发签名的官方插件。关闭后会停用这些插件，保留其数据',
  },
} as const;
