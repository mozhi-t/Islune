# UI 自动化

浏览器回归使用 pnpm test:e2e --workers=1，配置端口 1421，由 Playwright 启停 Vite。当前测试位于 browser/，夹具位于 fixtures/，覆盖 HeroUI 输入与键盘、表单、菜单、插件 CSP、编辑器、设置布局、主页撤销重做和禁用圆钮实色背景。运行结束后不要额外保留占用开发端口的手动服务。

旧 WebGL 光学、液桥和拖动分段导航用例已删除。历史测量与原生执行证据保留在根 PROGRESS.md，不能计为当前版本的复测结果。浏览器截图在 .test-runtime/ui，失败痕迹在 test-results/browser。

原生 Windows 验证使用 pnpm test:desktop:windows，依赖隔离的 WebView2 数据目录和桌面驱动；发行安装验证使用 pnpm test:installer:windows。当前界面调整的真实执行范围以 PROGRESS.md 最新条目为准。Linux/macOS 与尚未运行的原生流程不能视为通过。
