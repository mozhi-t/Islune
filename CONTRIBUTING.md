# 为 Islune 做贡献

欢迎报告问题、改进文档、补测试或提交代码。参与前请阅读[社区行为准则](CODE_OF_CONDUCT.md)。以下命令以 Windows PowerShell 为例，除克隆步骤外均在仓库根目录运行。

## 1. 确定改动范围

| 你想改进的内容                       | 从哪里开始                                                                                    |
| ------------------------------------ | --------------------------------------------------------------------------------------------- |
| 桌面窗口、设置、存储、同步、插件宿主 | [桌面应用](apps/desktop)                                                                      |
| Android 客户端                       | [移动端开发与联调](apps/mobile/README.md)                                                     |
| 共享组件、插件协议、SDK 和 CLI       | [共享包](packages)                                                                            |
| 修改官方插件或申请收录第三方插件     | [Islune-plugins 贡献指南](https://github.com/mozhi-t/Islune-plugins/blob/dev/CONTRIBUTING.md) |

先搜索已有 [Issues](https://github.com/mozhi-t/Islune/issues) 和 [PR](https://github.com/mozhi-t/Islune/pulls)。报告缺陷时写明系统、版本或提交号、最短复现步骤、预期和实际结果。用测试数据复现后再附截图或日志。

小修复可以直接提 PR。新功能、数据库迁移或协议变更建议先开 Issue 讨论兼容性和方案。跨仓库改动分别提 PR，互相链接并注明合并顺序。

## 2. 从 dev 创建工作分支

工作分支按 `类型/简短描述` 命名。类型与改动目的对应，描述使用小写英文，单词之间用连字符连接。每个分支聚焦一项改动。

- `feat/tray-shortcuts` 新增托盘快捷操作
- `fix/tray-restore` 修复主窗口从托盘恢复的问题
- `docs/windows-build` 更新 Windows 构建说明
- `test/sync-retry` 补充同步重试测试

在 GitHub 上 Fork [Islune](https://github.com/mozhi-t/Islune)。即使 Fork 只复制了 `main`，也可以从上游取得 `dev`。将下面的 `YOUR-USERNAME` 换成你的 GitHub 用户名。以下示例创建修复分支。

```powershell
git clone https://github.com/YOUR-USERNAME/Islune.git
Set-Location Islune
git remote add upstream https://github.com/mozhi-t/Islune.git
git fetch upstream
git switch -c fix/tray-restore upstream/dev
```

已有本地副本时，先用 `git remote -v` 确认 `origin` 指向你的 Fork、`upstream` 指向原仓库。确认没有未提交的改动后，执行最后两行即可。

## 3. 安装依赖并运行

准备 Git、Node.js 24+、pnpm 12.6.0 和 Rust stable（含 rustfmt、Clippy）。Windows 桌面开发还需 MSVC C++、Windows SDK、WebView2、原生 Perl 和 NASM，详见 [Windows 构建说明](docs/build-and-package.md)。只改文档时可跳过应用环境安装。

```powershell
pnpm install --frozen-lockfile
pnpm run doctor
$env:ISLUNE_DATA_DIR = Join-Path (Get-Location) '.test-runtime/manual'
pnpm dev
```

首次启动时在应用中创建测试数据库。上面的目录覆盖仅对调试版生效，退出后可执行 `Remove-Item Env:ISLUNE_DATA_DIR`。仅预览界面可运行 `pnpm dev:web` 并打开 <http://127.0.0.1:1590>。数据库、系统托盘和原生通信需要桌面宿主。

Android 开发请按[移动端说明](apps/mobile/README.md)配置 JDK、Android SDK、NDK 和 Rust 目标，在模拟器或真机上验证。

## 4. 实现并验证

先复现问题，尽量补上能在修改前失败的回归测试。修改共享 UI 前，按[开发说明](DEVELOPMENT.md)使用 HeroUI React MCP 查阅对应版本的组件文档和示例，遵循[设计规范](DESIGN.md)。调整数据库时，用旧版测试库验证升级后仍能读取原有数据。

按改动选择检查，涉及多个模块时合并执行。

| 改动             | 验证方式                                                                                                                          |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 文档             | 预览 Markdown，检查链接、路径与示例命令                                                                                           |
| 前端或共享包     | `pnpm format:check` 和 `pnpm check`（类型、Vitest、前端构建）                                                                     |
| 共享界面或交互   | `pnpm audit:ui`，首次运行先执行 `pnpm exec playwright install chromium`，关闭手动启动的预览服务后运行 `pnpm test:e2e --workers=1` |
| Rust             | `pnpm format:rust`、`pnpm lint:rust`、`pnpm test:rust`                                                                            |
| Windows 原生功能 | 按 [E2E 说明](tests/e2e/README.md)准备桌面驱动，运行 `pnpm test:desktop:windows`                                                  |
| Android          | 在受影响的设备和屏幕方向上复测，记录设备和系统版本                                                                                |

更多专项检查见[开发与验证](DEVELOPMENT.md)。默认跳过的 Rust 用例要单独运行才能算作通过。改动依赖时同步提交相应锁文件。

## 5. 提交并推送

按[Git 提交规范](GIT_COMMIT_CONVENTION.zh-CN.md)使用 `type(scope): 中文描述` 格式，标题和中文正文之间空一行。中文描述以「新增」「修复」「优化」「完善」等动词开头，写清具体改动，标题含前缀最多 50 个字符，末尾不加句号。正文补充细节，测试结果写进 PR。Android 和桌面端的改动分开提交，除非两端改动完全相同。

以下示例用 `git add -p` 逐块选择改动。新文件需另用 `git add -- 文件路径` 添加。提交前核对暂存内容，排除数据库、附件、凭据、测试日志和构建产物。

```powershell
git status --short
git add -p
git diff --cached
git diff --cached --check
git commit -m "fix(desktop/tray): 修复点击 Windows 托盘图标后主窗口无法恢复的问题" -m "主窗口隐藏到托盘后，再次点击托盘图标即可显示原来的窗口。"
git fetch upstream
git merge upstream/dev
git push -u origin HEAD
```

如果合并出现冲突，先解决冲突、暂存并执行 `git merge --continue`，再复测受影响的功能并推送。

## 6. 发起并跟进 PR

在 [GitHub](https://github.com/mozhi-t/Islune/pulls) 选择 **New pull request**，选择跨 Fork 比较。确认目标为 **mozhi-t/Islune 的 dev**，来源为你的工作分支。检查 Files changed，只保留本次任务相关文件。普通贡献无需创建发行标签或打包安装程序，发版流程见[桌面发行](releases/README.md)。

标题概括改动，正文可复制下面的提纲。希望提前讨论方案时可先创建 Draft PR。

```markdown
## 问题与关联 Issue

说明触发条件、原有行为和期望结果。

## 改动与影响

说明改动后的行为、受影响平台以及数据或协议兼容性。界面改动附脱敏前后截图。

## 验证

列出环境、实际运行的命令、结果和手动复现步骤。注明未验证的部分及原因。
```

收到评审意见后，在原分支追加提交，复测并执行 `git push`。在对应讨论中说明结果或尚存的分歧，准备好后请求复审。
