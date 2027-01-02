<p align="center">
  <img src="apps/desktop/src-tauri/icons/128x128.png" width="104" height="104" alt="Islune">
</p>

<h1 align="center">Islune</h1>

<p align="center"><strong>用插件，打造一款属于自己的 All In One 软件</strong></p>

## 什么是 Islune？

Islune 是一款以「万物皆可插件」为核心理念的开源软件。它可以是记录生活的笔记软件、处理工作的效率工具，也可以是规划日程的时间管理软件。您既可以只启用一款插件，也可以通过自由组合插件，打造一款适合自己生活和工作习惯的综合性软件。

以笔记插件为例，搭配碎片笔记，就能随手收集写作素材，再整理成文。搭配任务清单和白板，则可以用白板梳理项目思路，用笔记记录方案，再把待办事项列入清单，跟进项目进度。

## 核心特点

- **按需组合插件**。每个插件都能单独安装、启用和更新。除了[官方插件](https://github.com/mozhi-t/Islune-plugins/blob/dev/README.md#官方插件表)，您还可以安装第三方插件，或[自己开发插件](docs/plugin-development/getting-started.md)。
- **个性化主页**。用不同插件提供的小组件搭建自己的主页，一眼就能看到关心的数据。自由调整组件的大小和位置，让布局既美观，又方便快速浏览。
- **隐私保护**。新建数据库默认加密。您还可以设置隐私密码，选择哪些操作需要验证身份，或开启防截屏模式。
- **本地优先**。数据直接保存在您的设备上，无需配置云服务，断网时也能查看和编辑本地内容。
- **备份与同步**。您可以随时将加密备份导出到本地。需要在多台设备间同步数据时，可接入自己选择的 S3 兼容存储服务。

## 技术栈与架构

Islune 采用主程序与插件分离的架构。主程序负责界面框架、数据管理和系统服务，插件实现具体功能。两者通过插件协议通信，可以分别开发和发布。

| 模块         | 技术栈                             | 职责                                                   |
| ------------ | ---------------------------------- | ------------------------------------------------------ |
| 桌面端       | Tauri 2、React、TypeScript、HeroUI | 管理窗口和导航，展示主页、小组件和插件页面             |
| 核心服务     | Rust、SQLite、SQLCipher            | 处理数据读写、权限校验、加密备份和同步                 |
| 插件运行环境 | WebAssembly、Extism、WebView       | 运行插件逻辑，隔离独立页面，通过受控接口提供主程序服务 |

更多技术细节见[架构说明](docs/architecture/overview.md)。

## 下载与安装

1. 前往 [GitHub Releases](https://github.com/mozhi-t/Islune/releases)，选择适合操作系统的安装包，按提示完成安装。
2. 首次启动时，创建本地数据库或从备份恢复数据。请妥善保管根秘钥和保护口令。
3. 打开「插件管理」，点击「插件市场」旁的「浏览」，点击「获取官方目录」，选择「查看并安装」并确认权限。也可以开启「允许安装本地插件包」，从「本地插件包」导入 .islune-plugin 文件。
4. 回到主页，点击「编辑主页 → 添加组件」，拖动组件或四角调整布局，退出编辑时自动保存。

[个性化主页](docs/user-guide/dashboard.md) · [管理插件](docs/user-guide/plugins.md) · [备份与恢复](docs/user-guide/sync.md)

## 从源码运行

以 Windows 桌面端为例。先安装 Git、Node.js 24 或更高版本、pnpm 12.6.0 和 Rust stable，再按[构建说明](docs/build-and-package.md)配置 Windows 开发环境。在 PowerShell 中运行以下命令。

```powershell
git clone --branch dev https://github.com/mozhi-t/Islune.git
Set-Location Islune
pnpm install --frozen-lockfile
pnpm run doctor
pnpm dev
```

只需预览界面时，可以运行 `pnpm dev:web`。需要测试签名目录时，请按[开发指南](DEVELOPMENT.md#代码与数据边界)配置测试目录。

开发 Android 端时，按[移动端联调指南](apps/mobile/README.md)配置 SDK 和模拟器，在本仓库根目录运行 `pnpm dev:android`。命令会构建并启动设备上的「Islune」，更新时保留应用数据。

## 开发插件

现有插件无法满足您的需求？您还可以自行开发插件，或借助 AI 把想法变成可用的插件。

向 AI 描述您想实现的功能和使用场景，并提供[插件开发入门](docs/plugin-development/getting-started.md)和 [TypeScript SDK 文档](docs/plugin-development/sdk.md)，让它协助编写代码、配置插件清单和排查错误。完成后，用 CLI 打包成 `.islune-plugin` 文件，在 Islune 中核对权限并测试功能。

如果您愿意分享自己的插件，发布后可填写[第三方插件提交表单](https://github.com/mozhi-t/Islune-plugins/issues/new?template=submit-plugin.yml)，申请收录到插件市场。

## 反馈与贡献

欢迎在 [Issues](https://github.com/mozhi-t/Islune/issues) 提出建议或报告问题。报告问题时，请注明操作系统、Islune 版本和复现步骤。分享截图或日志前，请移除个人信息。

如果您想改进主程序、补充测试或完善文档，请阅读[贡献指南](CONTRIBUTING.md)和[社区行为准则](CODE_OF_CONDUCT.md)。修改官方插件请前往 [Islune-plugins](https://github.com/mozhi-t/Islune-plugins/blob/dev/CONTRIBUTING.md)。

## 开源许可

Islune 采用 [Apache License 2.0](LICENSE)。

Copyright © 2026 MoZhi.
