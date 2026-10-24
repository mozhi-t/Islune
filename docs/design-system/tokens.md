# 设计 Tokens

共享样式源为 `packages/ui/src/styles.css`，应用外壳和浮岛布局分别位于 `apps/desktop/src/styles/app.css`、`apps/desktop/src/components/action-island.css`。Tailwind 4 扫描共享包与桌面源码。主题通过根节点 `data-theme` 切换，Tokens 使用 CSS 自定义属性。

| Token             | 浅色      | 深色      |
| ----------------- | --------- | --------- |
| `--background`    | `#f3f5f7` | `#14181e` |
| `--sidebar`       | `#edf0f3` | `#1b222b` |
| `--surface`       | `#ffffff` | `#242c37` |
| `--surface-hover` | `#e9eef3` | `#313d4b` |
| `--text`          | `#202832` | `#f1f4f9` |
| `--muted`         | `#596577` | `#b0bacb` |
| `--accent`        | `#275fb2` | `#a4c7ff` |
| `--accent-soft`   | `#e4edf9` | `#293d59` |
| `--danger`        | `#a52d3b` | `#ffb4bf` |

## 玻璃材质

| Token                                      | 用途                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------ |
| `--glass-blur`                             | 默认 `24px`                                                                          |
| `--glass-filter`                           | `blur(var(--glass-blur)) saturate(1.5)`，供 `backdrop-filter` 与 WebKit 前缀版本共用 |
| `--glass-background`                       | 侧栏、GlassSurface 和普通面板的半透明底色与高光渐变                                  |
| `--glass-background-strong`                | Dialog、浮岛等浮层更厚的材质                                                         |
| `--glass-border`、`--glass-highlight`      | 玻璃边缘与内高光，浅深主题分别定义                                                   |
| `--glass-shadow`、`--glass-shadow-raised`  | 普通表面与浮层的内高光、底边和有偏移的柔和阴影                                       |
| `--glass-control-background/border/shadow` | 普通按钮材质                                                                         |
| `--glass-primary-background/border`        | 主要操作使用的蓝色着色玻璃                                                           |
| `--glass-danger-background`                | 危险操作使用的红色着色玻璃                                                           |
| `--input-background`                       | 输入框的可读底色                                                                     |

各材质背景可包含渐变，因此消费者使用 `background`，不能直接将其传给只接受单色的属性。具体透明度和阴影值以共享样式为准；页面不要重新建立一套按钮材质。

## 尺寸与文字

默认表面圆角为 `--radius: 16px`，普通按钮和输入框为 12 px，Dialog 为 22 px。普通按钮最小高度 38 px、文字 13 px；浮岛圆角 26 px，其中按钮最小高度 42 px、圆角 19 px。应用侧栏的 `--rail-width` 为 64 px，常规图标触控区为 42 × 42 px、圆角 14 px；窗口高度不超过 740 px 时改为 38 × 38 px、圆角 12 px，并压缩图标间距。

字体优先 `system-ui`，再使用 Segoe UI、PingFang SC、Microsoft YaHei 等系统回退。应用默认文字 13 px，一级标题 28 px、字距 -0.8 px。焦点环为 accent 的 45% 透明混色，宽 3 px。选中文字、光标与细滚动条也跟随主题颜色。

## 无障碍偏好

根节点的 `reduce-transparency` 会将玻璃背景和输入框切为实色，并把 `--glass-filter` 设为 `none`。`high-contrast` 同时使用文字色边界和辅助文字，主要操作保留 accent 边界。`reduce-motion` 停用动画与过渡，并取消按钮缩放。

系统的 `prefers-reduced-motion`、`prefers-reduced-transparency` 和 `prefers-contrast: more` 也有对应降级。浏览器不支持背景模糊时使用实色底；强制颜色模式对共享按钮、GlassSurface 和 Dialog 使用系统颜色。跨 WebView 的视觉、屏幕阅读器和完整对比度审核仍需分别验收。
