# 玻璃设计来源与许可

本轮按用户的四张控件样张、两个参考仓库及演示设计重新实现白底液态交互。下面记录实际研究的固定提交；上游后续变更不自动改变本项目。

| 项目                                                                                                                  | 固定提交                                 | 上游许可                                                                                                               | 本项目使用                                                          |
| --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| [liquid-glass-webgl](https://github.com/martin65536/liquid-glass-webgl/tree/0b90f9fc1cea8c7e59825f9aff1cbb96674b5b80) | 0b90f9fc1cea8c7e59825f9aff1cbb96674b5b80 | [GNU AGPL v3](https://github.com/martin65536/liquid-glass-webgl/blob/0b90f9fc1cea8c7e59825f9aff1cbb96674b5b80/LICENSE) | 阅读组件状态与场景设计、对照外观；未复制其源码或引入运行时          |
| [AndroidLiquidGlass](https://github.com/Kyant0/AndroidLiquidGlass/tree/65ab177e90e5c1d8c62e70cf7755841982da65f6)      | 65ab177e90e5c1d8c62e70cf7755841982da65f6 | [Apache-2.0](https://github.com/Kyant0/AndroidLiquidGlass/blob/65ab177e90e5c1d8c62e70cf7755841982da65f6/LICENSE)       | 改写圆角透镜轮廓、七波段光谱采样与控件压力/形变参数，保留版权与许可 |

Apache 全文和 NOTICE 位于 [packages/ui/third-party](../../packages/ui/third-party/)。`glass-optics.ts`、`glass-renderer.ts`、`controls.tsx` 文件头标明参考归属。安装资源继续随包携带许可，不把参考仓库源码作为应用依赖。

## 实际参考点

AndroidLiquidGlass 的 `Shaders.kt` 与 `Lens.kt` 提供圆角矩形 SDF、内缘圆弧轮廓和法线参考；本项目将其改写为 TypeScript 位移图。新控件还改写其随位置变化的七波段光谱权重，分别做双轴位移并保持白色与源 alpha。

`LiquidButton.kt` 的按压膨胀方向用于本轮按钮反馈：目标比例随高度变化，不再沿用旧 0.96 缩小。`LiquidToggle.kt`、`LiquidSlider.kt` 提供分离的压力、横纵形状及速度 spring 参考；本项目使用 MotionValue 与原生 checkbox/range，将交互、轨道场景和 SVG 滤镜整合到 DOM。

liquid-glass-webgl 的 `build-toggle.ts`、`build-slider.ts` 与[示例网站](https://glass.mt512.qzz.io/)用于理解白色静止滑块、按住才透明折射、轨道受透镜作用等状态关系。其 shader、场景捕获与 WebGL 渲染器没有移植到本仓库。

### 导航交互复核

2026-11-01 再次核对同一固定提交的 [`build-bottom-tabs.ts`](https://github.com/martin65536/liquid-glass-webgl/blob/0b90f9fc1cea8c7e59825f9aff1cbb96674b5b80/src/components/liquid-glass/catalog/build-bottom-tabs.ts)、[`methods-tabs.ts`](https://github.com/martin65536/liquid-glass-webgl/blob/0b90f9fc1cea8c7e59825f9aff1cbb96674b5b80/src/components/liquid-glass/renderer/methods-tabs.ts)、`methods-animation.ts`、`spring.ts`、`velocity-tracker.ts` 和 `methods-render-glass-element-pass-indicator.ts`。

可借鉴的状态关系是：目标位置与镜片呈现位置分离；点击与拖动分开，点击也经历压力、位移和退场，但不伪造拖动速度；镜片落位后才结束压力状态。该仓库的光学路径还合成场景与文字纹理后统一采样折射，不能与本项目的 SVG backdrop 路径等同。

Islune 的导航由现有 DOM/Motion 实现这些状态关系：位移使用玻璃按钮已有的 0.3s response，快速形变跟随器与之并行，以保留阻尼感和及时收缩。光学轮廓按该导航采用的 56px 镜片、10px 深度和 14px 位移比例缩小，修正此前把放大的开关边缘套在小导航上造成的文字卷入。导航保留用户要求的不回摆、无边缘模糊及固定轨道约束。这些是本项目的适配选择，不宣称对 WebGL 导航逐项照搬。原有开关、滑块的主要代码来源仍是上表所列 Apache-2.0 的 AndroidLiquidGlass。

## 本项目的实现边界

普通按钮和 Dialog 使用真实 DOM backdrop；开关和滑条在自己的小型轨道场景上运行七波段 filter，反向抵消外层形变以维持轨道尺寸。控件 filter uniforms 各自独立，PNG 位移纹理受尺寸上限和缓存约束；Canvas 液桥只用于主页圆按钮短时分离。

原生输入、命中判断、轨道点击与键盘不触发假按压、即时提交、快 tap 反馈、失焦/取消清理，以及 Tauri 生命周期由 Islune 整合实现。该路径是桌面 WebView 适配，不宣称与上游 Android 合成器或完整 WebGL 场景逐像素一致。

实现参数与降级见 [Liquid Glass](liquid-glass.md) 和[交互规范](interactions.md)。实际观感仍以当前产物和验收截图为准，许可归属不替代光学与交互验证。
