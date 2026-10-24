# Liquid Glass 实现

所有共享按钮、GlassSurface、Dialog、侧栏和页面浮岛复用 `packages/ui/src/styles.css` 的玻璃材质 Tokens。通过半透明底色、方向性高光、`backdrop-filter: blur(24px) saturate(1.5)`、明亮边缘和有偏移的柔和阴影表达玻璃厚度。浅深主题分别定义底色、透明度和高光，不用独立的页面按钮样式模拟不同材质。

普通表面使用 `--glass-background` 和 `--glass-shadow`；Dialog 与右下角浮岛使用更厚的 `--glass-background-strong` 和 `--glass-shadow-raised`。按钮复用 control 材质，主要操作使用同一体系中的蓝色着色玻璃，危险操作使用危险色。浮岛里的按钮减少重复边线与小阴影，由容器承担浮起的层级。

滤镜只作用于背景，文字和图标保持清晰。笔记正文不施加前景模糊；白板画布保留场景自身的背景。浮岛是功能层：页面滚动时位置固定，筛选和编辑器工具不为展示玻璃而离开其上下文。

Button 使用 CSS 按压反馈，常态 transform 过渡 160 ms，按压缩放至 0.97、过渡 80 ms。LiquidButton 是共享 Button 的兼容包装，LiquidGlassGroup 是普通布局容器；当前实现不使用 SVG goo 融合滤镜、背景形状测量循环或 Motion spring。

「减少透明效果」把材质 Tokens 替换为实色，并关闭背景模糊；「减少动态效果」停用过渡、动画和按钮缩放；「高对比度」使用实色底、明确边界和更强的辅助文字。对应系统媒体查询也提供降级。不支持背景模糊的环境使用实色背景，强制颜色模式对共享组件使用系统颜色。

这是 WebView 中的 CSS 玻璃材质，没有接入操作系统原生材质或真实光学折射。不同 WebView、低端 GPU、复杂画布与拖动时的开销仍需分别测量；不将浏览器截图或单一环境的交互通过等同于所有平台的性能结论。
