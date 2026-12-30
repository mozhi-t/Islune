# 开发插件

先了解 [Islune Plugin System 1.1](system.md) 的版本、权限和运行方式。

独立插件由清单、WASM 逻辑和可选的界面组成。你可以单独构建和更新插件，无需重新编译 Islune。

## 创建第一个插件

准备 Node.js 24+ 和 pnpm 12.6.0。在仓库根目录打开 Windows PowerShell，执行以下命令。发布前请将示例 ID 换成自己的唯一标识。

```powershell
pnpm install --frozen-lockfile
./docs/plugin-development/install-tools.ps1
pnpm plugin create plugins/examples/my-plugin --id com.example.myplugin --name "My Plugin"
pnpm plugin build plugins/examples/my-plugin
pnpm plugin validate plugins/examples/my-plugin
pnpm plugin pack plugins/examples/my-plugin
```

在 Islune 的「设置 → 插件」中开启第三方安装，从 `plugins/examples/my-plugin/dist/` 导入 `.islune-plugin` 文件。确认来源和请求的权限后安装。更新插件时递增清单中的 `version`，数据结构变化时还需递增 `schemaVersion` 并验证[升级与旧记录回放](migrations.md)。卸载时默认保留数据，重新安装使用相同 ID 和命名空间的插件后可继续读取。

## 申请收录到官方插件市场

在自己的仓库发布安装包后，前往插件仓库的 [Issues](https://github.com/mozhi-t/Islune-plugins/issues/new/choose)，选择「第三方插件提交」模板。填写插件名称、仓库地址、版本检测源、插件下载源和插件描述后提交。审核通过后，维护者会将插件加入官方插件市场的第三方目录。申请收录无需提交源码 PR。

## WASM 编译工具

CLI 使用 esbuild 输出 **CommonJS + ES2020**，再使用 [Extism JS PDK](https://github.com/extism/js-pdk) 的 `extism-js` 编译器。安装 Binaryen 的 `wasm-merge` 和 `wasm-opt`，将它们加入 PATH；设置 `EXTISM_JS` 可以指定编译器完整路径。仓库不会提交下载的编译工具。

`src/plugin.d.ts` 中 `declare module 'main'` 必须声明 `src/index.ts` 导出的全部入口函数，名字完全一致。CLI 在编译 WASM 前静态比对声明、源码导出和 Manifest 入口，不执行插件代码。遗漏声明可能导致 Extism JS 的索引跳板调用错误函数，因此编译会直接拒绝不一致的插件。

CLI 在编译时生成 `.build/plugin.d.ts`。如果源码没有声明 `extism:host`，CLI 会自动加入标准的 `islune_request` 导入，不修改源码。自行声明该模块时，请保留脚手架中的函数签名。CLI 还会核对调用宿主的 WASM 是否包含对应的函数导入。

Windows [安装脚本](install-tools.ps1)将 Extism JS PDK `v1.7.0` 和 Binaryen `version_133` 下载到 `.tools/` 并校验 SHA-256。CLI 会自动添加工具路径。

`pnpm plugin dev plugins/examples/my-plugin` 监听 `src/` 并重新编译、打包，不自动获得宿主权限。逻辑没有 DOM、Node.js、文件系统或 setTimeout；后台定时任务使用 Core Scheduler。

Focus Timer 的完整示例位于 `plugins/examples/focus-timer`。只授予自身存储也能手动计时；通知及后台完成分别需要额外权限。

主程序与官方插件的通用 UI 统一采用 HeroUI v3，插件可通过 SDK 复用同一套共享组件。新增或修改官方组件前须使用 HeroUI React MCP 查阅官方文档和示例，详见 [组件开发要求](../design-system/heroui.md#组件开发要求)。第三方独立插件仍可使用其他组件库或自定义 HTML/CSS。`pnpm plugin create <目录> --ui` 可生成带独立 React 页面的插件；构建时自动打包页面、官方样式及依赖。完整说明见 [插件 UI 开发](ui.md)，示例位于 `plugins/examples/ui-components`。
