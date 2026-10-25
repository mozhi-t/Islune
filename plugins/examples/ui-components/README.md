# 共享 UI 示例

展示两种接入方式：主页 Widget 使用声明式 GlassSurface、GlassSwitch、GlassSlider；独立 React 页面使用完整的官方组件库（含主页同款圆形 GlassIconButton），并混入第三方图标和自定义 textarea。没有复制宿主组件或玻璃效果实现。

在项目根目录执行：

```powershell
pnpm install
pnpm plugin build plugins/examples/ui-components
pnpm plugin pack plugins/examples/ui-components
```

安装生成的 `.workspace-plugin` 后，可添加“玻璃控件”Widget，并从插件页面入口打开“共享 UI 示例”。独立页面的保存通过窗口绑定桥接调用 WASM `save`，数据只存入本插件的 storage。

组件 API、样式入口和第三方 UI 的接入方式见 [UI 开发指南](../../../../docs/plugin-development/ui.md)。
