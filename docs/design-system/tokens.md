# 设计 Tokens

当前规范见根 [DESIGN.md](../../DESIGN.md)，实现源为 packages/ui/src/theme.css、@heroui/styles 与共享 recipes。应用固定 light 主题；旧玻璃、压力、镜片和背景捕获变量已删除。

| Token                                | 当前值                     | 用途                 |
| ------------------------------------ | -------------------------- | -------------------- |
| --background / --sidebar / --surface | #fff                       | 页面与内容底色       |
| --text / --foreground                | #202124                    | 主文字               |
| --muted                              | #686b70                    | 辅助文字             |
| --accent / --focus                   | #086ad8                    | 主要动作、光标和焦点 |
| --accent-soft                        | #f2f5f8                    | 选中状态             |
| --border / --separator               | #ebebec                    | 分隔线               |
| --surface-hover                      | #f5f5f5                    | 中性表面             |
| --danger                             | #c84650                    | 危险操作             |
| --default                            | #f1f2f4                    | 默认按钮             |
| --radius / --field-radius            | 12px                       | 常用控件圆角         |
| --ease-out                           | cubic-bezier(.23,1,.32,1)  | 退出与披露过渡       |
| --ease-in-out                        | cubic-bezier(.77,0,.175,1) | 对称过渡             |

IconButton 为 56×56px，图标 22px，底色始终不透明；禁用图标 #96999e。Dialog 圆角 12px，宽 560px／420px；菜单圆角 12px。设置导航 170px／120px，设置滑条行 320px、读数 38px、间隔 16px。

正文使用系统字体栈，中文回退 PingFang SC／Microsoft YaHei；正文 14px，h1 28px／650。HeroUI 的 field、default、accent 等变量在 theme.css 统一覆盖，插件使用同一 CSS 入口。

原生窗口独立使用 --window-titlebar-height:36px、--rail-width:64px、--window-chrome-background 与 --windows-mica-tint。Mica 着色不属于组件玻璃效果，减少透明和高对比可改用实色框架。

动效参数及键盘约定见 [交互规范](interactions.md)。

普通圆角矩形统一引用12px的--radius，HeroUI的--radius-xs至--radius-4xl及--field-radius映射至同一值。--ui-corner-shape为superellipse(1.25)，不支持corner-shape的浏览器保留普通圆角，参见[corner-shape文档](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/corner-shape)。圆形操作、头像、状态圆点和原生开关/滑块保留圆形或胶囊形，拼接边保持直角。小尺寸方形复选框使用独立圆角，普通 16px 复选框为 7px，18px 任务清单优先级复选框为 8px。
