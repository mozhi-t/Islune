# 插件 UI 与共享组件

桌面与 Android 的界面选择、清单字段和构建示例见[手机适配指南](mobile.md)。

新插件页面需要满足 [插件基础动效规范](motion.md)。

主程序、官方插件和共享基础组件统一使用 HeroUI v3，通过 `@islune/plugin-sdk/ui` 向插件开放。新增或修改共享组件、官方插件组件时，必须先使用 HeroUI React MCP 查阅对应版本的官方文档和示例，遵循 [组件开发要求](../design-system/heroui.md#组件开发要求)。第三方独立插件仍可自定义界面或引入其他组件库；这不改变主程序的通用组件选型。

旧 Glass／Liquid 前缀已移除，插件需更新组件名和声明式 type 后重新打包。名称对应见 [HeroUI 迁移](../design-system/heroui.md#命名迁移)。

## 完整 React 组件库

独立页面通过 `@islune/plugin-sdk/ui` 访问 `@islune/ui` 的全部公开导出；两者使用同一份实现，没有为插件复制精简版本。以后共享库新增导出，SDK 入口也会一并开放。

开放范围按整个桌面源码盘点，完整来源及导出清单见 [UI 开放清单](ui-inventory.md)，机器检查清单为 [ui-inventory.json](ui-inventory.json)。`pnpm audit:ui` 逐项核对宿主组合、全部桌面样式、公开组件、第三方视图库和视觉结构变化。

| 用途               | 导出                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| 操作与输入         | `Button`、`Input`、`NumberStepper`、`Field`、`Badge`                                                                     |
| 原生控件           | `Textarea`、`Select`、`Checkbox`；`Input` 支持原生输入类型，包括日期、时间、颜色和文件                                   |
| 设置               | `SettingGroup`、`SettingRow`、`Toggle`、`SettingsLayout`、`SettingsNav`、`SettingsPanel`                                 |
| 控件与容器         | `Surface`、`Switch`、`Slider`、`ActionGroup`、`ActionButton`                                                             |
| 圆形按钮           | `IconButton`（与主页右下角按钮共用实现及样式）                                                                           |
| 弹窗与空状态       | `Dialog`、`DialogFooter`、`Empty`、`confirmDialog`                                                                       |
| 状态与媒体         | `PageLoading`、`Loading`、`QueryError`、`ImagePreview`、`Toast`、`ToastViewport`                                         |
| 标题、布局与列表   | `PageHeader`、`Surface`、`SplitView`、`ListPane`、`VirtualList`、`FormGrid`、`FormActions`                               |
| 筛选与数据         | `FilterTabs`、`SegmentedControl`、`PluginTabs`、`SearchInput`、`DataTable`、`Chart`、`Progress`、`StatsGrid`、`StatCard` |
| 页面与业务呈现原语 | 导航、Widget、记录卡片、日历、任务、想法、白板、资源行等组件；完整名称见开放清单                                         |
| 全部样式           | `UiElement`、`uiClassNames`、`UiClassName`，以及 `ui/recipes.css`                                                        |
| 初始化             | `DialogHost`、`PluginUIProvider`                                                                                         |

组件属性及类型沿用共享库，包括 `SliderProps` 和 `ConfirmDialogOptions`。页面导入一次 `@islune/plugin-sdk/ui/styles.css`，然后在根节点挂载一次 `PluginUIProvider`，即可启用同一套字体、颜色、间距、实色表面、交互、弹窗和可访问性降级。Provider 已包含 ToastProvider 和 `DialogHost`，不要重复挂载。这个普通 CSS 入口包含全部宿主视觉样式，不要求插件配置 Tailwind；插件通过相应组件或类名组合自己的页面。

`UiElement` 可以使用清单中的任意现有样式类，例如 `<UiElement recipe="widget-heading">...</UiElement>`。已有页面中由多层选择器约束的样式保留上下文，例如 `SegmentedControl` 放在 `CalendarPage` 中；完整页面结构由插件自行组织。`asChild` 可把布局组件样式施加到插件自己的链接等元素上。

```tsx
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, Field, Switch, PluginUIProvider } from '@islune/plugin-sdk/ui';
import '@islune/plugin-sdk/ui/styles.css';
import './my-page.css';

function Page() {
  const [enabled, setEnabled] = useState(true);
  return (
    <main>
      <Field label="提醒">
        <Switch checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
      </Field>
      <Button onClick={() => setEnabled(false)}>关闭提醒</Button>
      <textarea aria-label="自定义编辑器" />
      {/* 在这里组合共享 HeroUI 控件和业务内容。 */}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(
  <PluginUIProvider>
    <Page />
  </PluginUIProvider>,
);
```

第三方 React 组件使用同一个 React 19 实例，并像普通项目一样在插件的 `package.json` 中声明依赖。非 React 页面可以使用其他框架或原生 HTML；无需加载 React 组件入口，也不强制导入官方样式。使用其他框架时仍可导入该 CSS，复用 `--text`、`--surface`、`--accent`、`--border`、`--radius` 等设计变量。自定义样式建议使用插件自己的类名前缀，避免覆盖共享组件的内部选择器。

### 主页同款圆形按钮

`IconButton` 共享主页右下角按钮的 56px 实色圆形、按压反馈及可访问性样式。它是普通按钮，位置、菜单和展开逻辑由插件自己决定；不会自动固定在右下角。主页自身管理可中断的展开逻辑。

```tsx
import { IconButton } from '@islune/plugin-sdk/ui';
import { Plus } from '@islune/plugin-sdk/ui/icons';

<IconButton aria-label="添加记录" onClick={addRecord}>
  <Plus />
</IconButton>;
```

必须提供 `aria-label`；其他属性与 `Button` 相同，包括 `variant`、`disabled`、`busy` 和原生按钮事件。在独立页面根节点导入官方样式并挂载 `PluginUIProvider`，即可启用共享样式与交互。

### 导航入口

`NavigationItem` 是宿主内置页面和第三方页面共用的侧栏入口，使用 HeroUI Button 的按压和焦点反馈。SDK 同步导出此组件；插件自建导航时可使用 `asChild` 包裹链接，并提供 `aria-label` 和 `title`。

### 插件图标

在清单的 `icon` 字段填写 [Lucide 图标名](https://lucide.dev/icons/)，例如 `file-text`、`telescope` 或 `cloud-moon`。也可以填写对应的 React 组件名，如 `FileText`。图标随主程序提供，无需联网。可用范围取决于宿主内置的 Lucide 版本。

```json
{
  "pages": [{ "id": "editor", "name": "文档", "icon": "file-text", "path": "ui/index.html" }],
  "sidebar": [{ "id": "nav-editor", "pageId": "editor", "name": "文档" }]
}
```

上例为 `contributes` 的片段。插件管理使用第一个页面的图标，侧栏默认沿用对应页面的图标，也可以单独声明 `sidebar[].icon`。命令、设置和小组件同样支持 `icon`。宿主只解析本地图标名，未识别的名字会回退到相应入口的默认图标。

独立页面可从 `@islune/plugin-sdk/ui/icons` 按需导入已知图标，工具提示可从 `@islune/plugin-sdk/ui` 导入 `Tooltip`。声明式视图通过 `Icon` 的 `name` 选择图标。

### 主程序使用的第三方视图库

这些独立入口重导出主程序所用版本；按需导入，不会把整套编辑器或白板加载进普通插件页面。

| SDK 入口                           | 内容                                                              | 额外样式                                      |
| ---------------------------------- | ----------------------------------------------------------------- | --------------------------------------------- |
| `@islune/plugin-sdk/ui/icons`      | Lucide 图标及类型                                                 | 无                                            |
| `@islune/plugin-sdk/ui/charts`     | Recharts 图表、坐标轴、图例与 Tooltip                             | 无                                            |
| `@islune/plugin-sdk/ui/editor`     | Tiptap、StarterKit、Image、TableKit、TaskList、TaskItem、Markdown | 官方样式中已有 `.tiptap` 规则                 |
| `@islune/plugin-sdk/ui/whiteboard` | Excalidraw、绘图/导出 API 与相关类型                              | `@islune/plugin-sdk/ui/whiteboard/styles.css` |
| `@islune/plugin-sdk/ui/grid`       | GridLayout、布局类型及 hooks                                      | `@islune/plugin-sdk/ui/grid/styles.css`       |

CLI 对所有 SDK 导出自动解析。使用白板时会把字体复制到插件的 `ui/excalidraw/fonts/`；入口设置同源字体路径，可在现有插件 CSP 下离线显示。第三方视图库的 props 沿用原库，插件提供自己的数据与保存回调。

## 创建与打包独立页面

### 悬浮菜单

`FloatingMenu`、`FloatingMenuItem`、`FloatingMenuSeparator` 与笔记编辑器共用定位、菜单键盘操作、外部点击关闭和实色样式。入口使用 HeroUI Popover，无需额外初始化。

菜单使用不透明背景、12px 平滑圆角和短进出动画。快速开关保留当前菜单内容，减少动态时直接到达最终状态。编辑器选区保留与虚拟锚点由共享 FloatingMenu 处理。

```tsx
const [anchor, setAnchor] = useState<HTMLElement | null>(null);
<>
  <Button onClick={(event) => setAnchor(event.currentTarget)}>操作</Button>
  <FloatingMenu
    open={!!anchor}
    onOpenChange={(open) => !open && setAnchor(null)}
    anchor={anchor}
    label="记录操作"
    placement="bottom-start"
    layout="list"
  >
    <FloatingMenuItem onSelect={saveRecord}>保存记录</FloatingMenuItem>
    <FloatingMenuSeparator />
    <FloatingMenuItem checked={enabled} closeOnSelect={false} onSelect={toggleEnabled}>
      启用提醒
    </FloatingMenuItem>
  </FloatingMenu>
</>;
```

`anchor` 支持元素、具有 `getBoundingClientRect()` 的虚拟元素／选区，以及 `{x,y,width?,height?}` 坐标；虚拟选区应提供 `contextElement` 以跟随内部滚动。`origin` 指定屏幕坐标中的展开原点，默认使用锚点边缘。`layout="toolbar"` 提供横向排列，`preserveFocus` 用于编辑器保留选区；调用方负责保留并恢复编辑器的逻辑选区。内容通过 children 自由组合，菜单项以 `onSelect` 执行业务，支持 disabled、checked 和 closeOnSelect。

声明式页面使用同名三个节点。FloatingMenu props 为 `open`、`anchorId`、`label`、`placement`、`layout`；anchorId 对应同一个插件视图内另一个 UiNode 的 id，宿主不允许跨插件寻找锚点。FloatingMenuItem 支持 text、label、disabled、checked、closeOnSelect，操作通过现有 action 执行；浮层关闭通过 action 发送 `{open:false}`。插件返回更新后的 open 状态即可再次打开。

完整 React 示例见 ui-components 示例插件中的“打开悬浮菜单”。

```powershell
pnpm plugin create plugins/examples/my-plugin --id com.example.myplugin --ui
pnpm install
pnpm plugin build plugins/examples/my-plugin
pnpm plugin pack plugins/examples/my-plugin
```

`--ui` 创建 React 入口 `src/ui.tsx` 和 `ui/index.html`，并声明 `entrypoints.ui` 与插件页面。CLI 在编译 WASM 后，将浏览器入口和依赖打包为 `ui/plugin-ui.js` 与 `ui/plugin-ui.css`，图片和字体等导入资源输出到 `ui/assets/`，随 `.islune-plugin` 离线分发。HTML 需要引用这两个文件；位于子目录的 HTML 应相应调整相对路径。`dev` 会监听 `src/`，因此页面代码和自定义 CSS 放在该目录中。

已有纯 HTML 页面继续直接打包；只有存在 `src/ui.tsx` 时才启用内置 React 构建。使用其他构建工具时，将最终 HTML、JS、CSS 与资源放入 `ui/`，再执行 `pack`。第三方组件及资源应打入插件包，不依赖远程 CDN。

### 使用 Islune 内置字体

官方插件及导入 `@islune/plugin-sdk/ui/styles.css` 的页面会使用宿主内置的 HarmonyOS Sans 和 HarmonyOS Sans SC。第三方插件只想复用字体时，可以在 `src/ui.tsx` 导入 `@islune/plugin-sdk/ui/fonts.css`。纯 HTML 页面可以直接引用 `<link rel="stylesheet" href="/islune-host/fonts/harmonyos-sans.css" />`。

字体由 Islune 在插件页面的同源地址提供，离线可用，无需声明权限或将字体放进插件包。共享样式默认设置页面字体，自定义组件也可以使用 `font-family: var(--islune-ui-fonts, system-ui)`。

浏览器页面通过 `@islune/plugin-sdk` 的 `invokePlugin<T>(entrypoint, payload)` 调用清单中声明的 WASM 函数。窗口也可从同一包导入 `web` 异步读写数据、存储和设置，详见[数据接口](data.md)。WASM 入口使用 `createPluginContext()`，React 与 DOM 代码仅放在浏览器入口。组件复用不增加原生权限，独立页面仍沿用现有窗口绑定、入口校验与 CSP。

## 声明式页面与 Widget

不需要独立页面时，WASM 可以直接 `output(UiNode)`，由宿主渲染共享组件。除原有组件外，还支持 `Field`、`Empty`、`Surface`、`ActionGroup`、`ActionButton`、`IconButton`、`Switch`、`Slider`、`Dialog`、`DialogFooter`。

| 组件                                 | 支持的 props                                                |
| ------------------------------------ | ----------------------------------------------------------- |
| Field                                | `label`、`hint`；children 为内容                            |
| Empty                                | `title`、`description`；children 为操作                     |
| Surface / ActionGroup / DialogFooter | 通过 children 组合                                          |
| ActionButton                         | `text`、`label`；children 可放 Text、Icon                   |
| IconButton                           | `label`、`text`、`variant`、`disabled`；children 可放 Icon  |
| Switch                               | `label`、`checked`、`disabled`                              |
| Slider                               | `label`、`value`、`min`、`max`、`step`、`disabled`          |
| Dialog                               | `open`、`title`、`description`、`size`（default / compact） |

开关事件包含布尔 `checked` / `value` 与 `fieldId`；滑块事件在提交时包含数值 `value` 与 `fieldId`，当前值也加入表单 `payload.values`。`Dialog` 关闭时立即本地关闭，并向 action 传递 `{ open: false }`；插件应保存关闭状态，再通过 `open: true` 重新打开。`DialogFooter` 仍使用宿主的固定底部布局。复杂组件组合、自定义交互和第三方 UI 使用独立页面完成。

完整可构建示例见 [`plugins/examples/ui-components`](../../plugins/examples/ui-components/README.md)。
