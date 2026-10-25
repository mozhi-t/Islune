# 设计 Tokens

根 [DESIGN.md](../../DESIGN.md) 是当前视觉规范与机器可读基础 token；`.impeccable/design.json` 保存 motion、shadow、breakpoint 和组件预览扩展。实现源为 `packages/ui/src/styles.css`、`controls.css`、应用 `styles/app.css` 与 `components/action-island.css`。没有第二套独立的深色视觉：App 固定 data-theme=light，设置显示“纯白”。

## 基础色

| CSS Token                            | 当前值                     | 用途                         |
| ------------------------------------ | -------------------------- | ---------------------------- |
| --background / --sidebar / --surface | #fff                       | 页面、普通内容及兼容侧栏底色 |
| --text                               | #202124                    | 主文字                       |
| --muted                              | #686b70                    | 辅助文字                     |
| --accent                             | #086ad8                    | 主要动作、光标、选中内容     |
| --accent-soft                        | #f2f5f8                    | 轻量业务元信息               |
| --surface-hover                      | #f5f5f5                    | 中性表面                     |
| --border                             | #ebebec                    | 分隔与输入边界               |
| --danger                             | #c84650                    | 危险操作与错误               |
| --input-background                   | #fff                       | 输入底色                     |
| 控件 --control-fill                  | 开关 #29c64f；滑条 #0088ff | 轨道状态与进度               |
| 控件 --control-track                 | #e5e5e5                    | 未填充轨道                   |

页面选中面使用 #f1f2f3，中性浅灰用于导航或内容状态。按钮悬停不改变底色、边界或高光，按住才通过圆形mask局部提亮已有背景。焦点为中性深灰2px outline，来自focus-visible，不能将鼠标悬停误用为键盘焦点。

## 局部材质

| Token                      | 当前含义                                              |
| -------------------------- | ----------------------------------------------------- |
| --glass-blur               | 顶部消息模糊，默认10px；外观滑条0..20px，对话框清透   |
| --glass-filter             | blur(var(--glass-blur))，用于消息浮层兼容路径         |
| --glass-background         | #fff，普通内容不透明                                  |
| --glass-background-strong  | rgb(255 255 255 / 94%)，保留兼容Token                 |
| --dialog-background        | rgb(255 255 255 / 64%)，弹窗与提示玻璃底色            |
| --dialog-backdrop-blur     | 12px，仅弹窗玻璃背面柔化；前景文字不受影响            |
| --dialog-edge              | rgb(255 255 255 / 92%)，弹窗白色边缘                  |
| --dialog-primary           | rgb(0 95 207 / 94%)，弹窗主要按钮，配白字             |
| --dialog-danger            | rgb(190 42 56 / 94%)，弹窗危险按钮，配白字            |
| --glass-control-background | rgb(255 255 255 / 16%)，普通按钮各状态共用            |
| --glass-control-border     | rgb(0 0 0 / 8%)                                       |
| --glass-control-shadow     | 0 2px 7px rgb(0 0 0 / 4%)                             |
| --glass-primary-background | rgb(255 255 255 / 16%)                                |
| --glass-danger-background  | rgb(245 170 180 / 16%)                                |
| --glass-shadow             | none，普通内容面无投影                                |
| --glass-shadow-raised      | 0 8px 28px rgb(0 0 0 / 9%), 0 1px 4px rgb(0 0 0 / 4%) |
| --liquid-filter            | renderer 为局部材质分配的 filter 引用                 |
| 控件 --control-press       | 控件子树私有的压力 0..1；不作为全局继承动效变量       |

背景、输入和普通内容没有旧渐变，不为页面重新定义玻璃。控件静止时用实白层覆盖场景，仅按住时按压力显露折射。具体七波段、纹理与私有参数见 [Liquid Glass](liquid-glass.md)。

按钮静止、悬停、按住与释放均沿用同一背景，不再在72%/78%白膜与16%薄层之间切换。`data-glass-pressed=true` 只增加白色边界、内缘和局部光晕；保留兼容名的 `--glass-pressed-background` 用于浅红叉号的固定语义底材质。普通按钮与浮动圆按钮各保留原有层级阴影。ghost 仍保持透明，仅在按住或键盘焦点状态进入局部光学路径，悬停不显示底板或高光。

渲染器维护data-liquid-glass的button / control / sheet用途。data-glass-renderer的refractive表示单镜片增强路径，tiled表示弹窗边缘的分区折射，nested表示Dialog内避免重复折射，frosted表示兼容/偏好降级；滑块rest表示当前无压力。声明这些属性本身不构成像素验收。

## 尺寸与文字

窗口框架新增 `--window-titlebar-height:36px`、`--rail-width:64px` 和 `--window-chrome-background`：普通预览为#f3f3f3，Windows 壁纸云母样式独立放在桌面端，默认使用44%白色覆盖露出系统合成材质。仅桌面端的非继承 `--windows-mica-tint` 默认为0.56，可由云母开关下的着色子设置调节0–1；白色覆盖为1减去该值。共享 UI 只保留通用框架底色。右侧内容仍为白色，四角圆角12px，右侧与底部各留8px。透明仅用于窗口框架；减少透明及高对比使用实色背景。

| 对象                       | 当前尺寸                                        |
| -------------------------- | ----------------------------------------------- |
| 共享内容圆角 --radius      | 14px                                            |
| 普通按钮 / 输入 / 应用卡片 | 12px 圆角                                       |
| Dialog                     | 40px 圆角；默认宽560px、确认框420px，受视口限制 |
| DialogFooter按钮           | 最小高48px；999px圆角；14px文字；12px20px内边距 |
| 普通按钮                   | 最小高 38px；13px / 550 文字；8px 14px padding  |
| 浮动动作                   | 56×56px；圆形；竖向空隙 14px                    |
| 图标侧栏                   | 宽 64px；入口 42×42px；小高度时 38×38px         |
| 开关                       | 64×28px 轨道；44px 命中高度                     |
| 滑条                       | 6px 轨道；44px 命中高度                         |
| 两种静止滑块               | 40×24px；基础按压目标 1.5 倍                    |
| 主内容                     | 常规 32px 40px 116px 内边距                     |

正文优先系统字体栈，中文回退 PingFang SC / Microsoft YaHei；应用字号 14px，h1 为 28px / 650、字距 -0.8px。金额、统计与控件 output 使用等宽数字特性。滚动条、caret 和 selection 由共享样式定义。

## 动效与降级

--ease-out 为 cubic-bezier(0.23,1,0.32,1)，--ease-in-out 为 cubic-bezier(0.77,0,0.175,1)。普通按钮临界阻尼 response 0.3s，目标比例随高度计算；圆操作展开/回位及控件各 spring 参数见[交互规范](interactions.md)，不再使用旧按钮 0.96 缩小规则。

reduce-motion、reduce-transparency、high-contrast 以及对应系统媒体查询实时生效。减少动态关闭弹簧、方向形变、位移和惯性，按住仍即时显露静态光晕或滑块镜片，释放即时恢复，不清空当前指针交互；减少透明与高对比关闭装饰折射并保留明确边界，强制颜色使用系统可读色。降级不取消原生输入或键盘行为。
