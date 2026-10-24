# 开发插件

第三方插件包含清单、真实 WASM 逻辑和可选的独立页面。编译插件无需重新编译星序。

项目根目录运行：

```powershell
pnpm install
pnpm plugin create plugins/examples/my-plugin --id com.example.myplugin --name "My Plugin"
pnpm plugin build plugins/examples/my-plugin
pnpm plugin validate plugins/examples/my-plugin
pnpm plugin pack plugins/examples/my-plugin
```

安装包输出到插件目录的 `dist/`。从星序插件管理页导入，核对请求权限、来源以及未签名提示后安装。更新需要提高 Manifest 的 `version`；Schema 变化还需提高 `schemaVersion`。卸载默认保留数据，重新安装同一 ID/namespace 可以继续读取。

## WASM 编译工具

CLI 使用 esbuild 输出 **CommonJS + ES2020**，再使用 [Extism JS PDK](https://github.com/extism/js-pdk) 的 `extism-js` 编译器。安装 Binaryen 的 `wasm-merge` 和 `wasm-opt`，将它们加入 PATH；设置 `EXTISM_JS` 可以指定编译器完整路径。仓库不会提交下载的编译工具。

`src/plugin.d.ts` 中 `declare module 'main'` 必须声明 `src/index.ts` 导出的全部入口函数，名字完全一致。CLI 在编译 WASM 前静态比对声明、源码导出和 Manifest 入口，不执行插件代码。遗漏声明可能导致 Extism JS 的索引跳板调用错误函数，因此编译会直接拒绝不一致的插件。

本机验证固定使用 Extism JS PDK 发布包 `v1.7.0` 与 Binaryen `version_133`。下载至 `.tools/` 并验证发布的 SHA-256；可使用本目录的 `install-tools.ps1`。CLI 自动将 `.tools/`、`.tools/binaryen-version_133/bin/` 加入子进程 PATH。官方 v1.7.0 Windows 可执行文件目前报告内部版本 1.6.1，以发布包及校验和作为复现依据。

`dev` 监听 `src/` 并重新编译、打包，不自动获得宿主权限。逻辑没有 DOM、Node.js、文件系统或 setTimeout；后台定时任务使用 Core Scheduler。

Focus Timer 的完整示例位于 `plugins/examples/focus-timer`。只授予自身存储也能手动计时；通知及后台完成分别需要额外权限。
