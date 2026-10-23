# Liquid Glass 实现

GlassSurface 使用半透明 surface 混色、20 px backdrop blur、饱和度、内高光与轻量阴影。LiquidGlassGroup 使用 SVG GaussianBlur 与 ColorMatrix，LiquidButton 把背景层和文字图标分开，避免对可读内容施加模糊。

按钮采用 Motion spring：stiffness 320、damping 28，hover/tap 仅做小比例缩放；组间距在 hover 时调整。该效果是 CSS/SVG 的视觉近似，不提供原生光学折射或系统材质接口。

重点用于主页操作组和轻量浮层；笔记正文、日历主体及密集数据使用清楚的实色背景。减少透明模式禁用 backdrop blur 并改为实色，减少动态模式及 prefers-reduced-motion 停用动画/过渡。

真实 Windows WebView2、macOS WKWebView、Linux WebKitGTK 等渲染差异、低端 GPU 和拖拽性能尚需测试。任何玻璃材质都不能遮挡焦点环、降低文字可读性或替代业务 Loading/Error 反馈。
