# 插件 UI 与共享组件

插件可以复用星序内部的完整共享 UI 组件库，也可以自行编写界面、引入其他 UI 组件库，或混合使用。官方组件是保持风格一致的可选基础，不限制插件的页面结构或组件选择。

## 完整 React 组件库

独立页面通过 `@workspace/plugin-sdk/ui` 访问 `@islune/ui` 的全部公开导出；两者使用同一份实现，没有为插件复制精简版本。以后共享库新增导出，SDK 入口也会一并开放。

开放范围按整个桌面源码盘点，完整来源及导出清单见 [UI 开放清单](ui-inventory.md)，机器检查清单为 [ui-inventory.json](ui-inventory.json)。`pnpm audit:ui` 逐项核对宿主组合、全部桌面样式、公开组件、第三方视图库和视觉结构变化。

| 用途               | 导出                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| 操作与输入         | `Button`、`Input`、`Field`、`Badge`                                                                                      |
| 原生控件           | `Textarea`、`Select`、`Checkbox`；`Input` 支持原生输入类型，包括日期、时间、颜色和文件                                   |
| 设置               | `SettingGroup`、`SettingRow`、`Toggle`、`SettingsLayout`、`SettingsNav`、`SettingsPanel`                                 |
| 玻璃控件与容器     | `GlassSurface`、`GlassSwitch`、`GlassSlider`、`LiquidGlassGroup`、`LiquidButton`                                         |
| 圆形玻璃按钮       | `GlassIconButton`（与主页右下角按钮共用实现及样式）                                                                      |
| 弹窗与空状态       | `Dialog`、`DialogFooter`、`Empty`、`confirmDialog`                                                                       |
| 状态与媒体         | `Loading`、`QueryError`、`ImagePreview`、`Toast`、`ToastViewport`                                                        |
| 标题、布局与列表   | `PageHeader`、`Surface`、`SplitView`、`ListPane`、`VirtualList`、`FormGrid`、`FormActions`                               |
| 筛选与数据         | `FilterTabs`、`SegmentedControl`、`PluginTabs`、`SearchInput`、`DataTable`、`Chart`、`Progress`、`StatsGrid`、`StatCard` |
| 页面与业务呈现原语 | 导航、Widget、记录卡片、日历、任务、想法、白板、资源行等组件；完整名称见开放清单                                         |
| 全部样式           | `UiElement`、`uiClassNames`、`UiClassName`，以及 `ui/recipes.css`                                                        |
| 初始化             | `GlassEffects`、`DialogHost`、`PluginUIProvider`                                                                         |

组件属性及类型沿用共享库，包括 `GlassSliderProps` 和 `ConfirmDialogOptions`。页面导入一次 `@workspace/plugin-sdk/ui/styles.css`，然后在根节点挂载一次 `PluginUIProvider`，即可启用同一套字体、颜色、间距、玻璃材质、交互、弹窗和可访问性降级。Provider 已包含 `GlassEffects` 和 `DialogHost`，不要重复挂载。这个普通 CSS 入口包含全部宿主视觉样式，不要求插件配置 Tailwind；插件通过相应组件或类名组合自己的页面。

`UiElement` 可以使用清单中的任意现有样式类，例如 `<UiElement recipe="widget-heading">...</UiElement>`。已有页面中由多层选择器约束的样式保留上下文，例如 `SegmentedControl` 放在 `CalendarPage` 中；完整页面结构由插件自行组织。`asChild` 可把布局组件样式施加到插件自己的链接等元素上。

```tsx
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, Field, GlassSwitch, PluginUIProvider } from '@workspace/plugin-sdk/ui';
import '@workspace/plugin-sdk/ui/styles.css';
import './my-page.css';

function Page() {
  const [enabled, setEnabled] = useState(true);
  return (
    <main>
      <Field label="提醒">
        <GlassSwitch checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
      </Field>
      <Button onClick={() => setEnabled(false)}>关闭提醒</Button>
      <textarea aria-label="自定义编辑器" />
      {/* 这里也可以放第三方组件库的组件。 */}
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

### 主页同款圆形玻璃按钮

`GlassIconButton` 共享主页右下角按钮的 56px 圆形、清透材质、背景折射、边缘光效、按压反馈及可访问性样式。它是普通按钮，位置、菜单和展开逻辑由插件自己决定；不会自动固定在右下角。主页自身继续管理展开、液桥和拖拽逻辑。

```tsx
import { GlassIconButton } from '@workspace/plugin-sdk/ui';
import { Plus } from '@workspace/plugin-sdk/ui/icons';

<GlassIconButton aria-label="添加记录" onClick={addRecord}>
  <Plus />
</GlassIconButton>;
```

必须提供 `aria-label`；其他属性与 `Button` 相同，包括 `variant`、`disabled`、`busy` 和原生按钮事件。在独立页面根节点导入官方样式并挂载 `PluginUIProvider`，即可启用完整玻璃效果。

### 导航入口

`NavigationItem` 是宿主内置页面和第三方页面共用的侧栏玻璃入口，复用收藏按钮的按压、阻力拉动与回弹。第三方插件只需声明 sidebar 页面贡献，宿主会自动应用组件与材质。SDK 同步导出此组件；插件自建导航时可使用 `asChild` 包裹链接，并提供 `aria-label` 和 `title`。实际拖动后松手不会触发跳转；减少动态、高对比等偏好沿用共享玻璃控件的降级行为。

### 主程序使用的第三方视图库

这些独立入口重导出主程序所用版本；按需导入，不会把整套编辑器或白板加载进普通插件页面。

| SDK 入口                              | 内容                                                              | 额外样式                                         |
| ------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------ |
| `@workspace/plugin-sdk/ui/icons`      | Lucide 图标及类型                                                 | 无                                               |
| `@workspace/plugin-sdk/ui/charts`     | Recharts 图表、坐标轴、图例与 Tooltip                             | 无                                               |
| `@workspace/plugin-sdk/ui/editor`     | Tiptap、StarterKit、Image、TableKit、TaskList、TaskItem、Markdown | 官方样式中已有 `.tiptap` 规则                    |
| `@workspace/plugin-sdk/ui/whiteboard` | Excalidraw、绘图/导出 API 与相关类型                              | `@workspace/plugin-sdk/ui/whiteboard/styles.css` |
| `@workspace/plugin-sdk/ui/grid`       | GridLayout、布局类型及 hooks                                      | `@workspace/plugin-sdk/ui/grid/styles.css`       |

CLI 对所有 SDK 导出自动解析。使用白板时会把字体复制到插件的 `ui/excalidraw/fonts/`；入口设置同源字体路径，可在现有插件 CSP 下离线显示。第三方视图库的 props 沿用原库，插件提供自己的数据与保存回调。

## 创建与打包独立页面

### 玻璃悬浮菜单

`FloatingMenu`、`FloatingMenuItem`、`FloatingMenuSeparator` 与笔记编辑器共用定位、弹性展开、背景折射与边角扭曲。`PluginUIProvider` 和现有样式入口已包含所需材质，无需额外初始化。

菜单材质为70%白色底与4px背景柔化，镜片和文字分层。紧凑菜单使用整片透镜处理折射和模糊，RGB使用相同采样位移，不增加边缘色散，消除边缘分块与中央重复合成的接缝；背景模糊在展开和退出动画期间持续生效。快速反复开关会重新定位并中断当前动画，前景不使用圆形裁切；关闭期间保留原菜单内容。减少透明和高对比模式自动使用实色并关闭背景滤镜。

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

完整 React 示例见 ui-components 示例插件中的“打开玻璃悬浮菜单”。

```powershell
pnpm plugin create plugins/examples/my-plugin --id com.example.myplugin --ui
pnpm install
pnpm plugin build plugins/examples/my-plugin
pnpm plugin pack plugins/examples/my-plugin
```

`--ui` 创建 React 入口 `src/ui.tsx` 和 `ui/index.html`，并声明 `entrypoints.ui` 与插件页面。CLI 在编译 WASM 后，将浏览器入口和依赖打包为 `ui/plugin-ui.js` 与 `ui/plugin-ui.css`，图片和字体等导入资源输出到 `ui/assets/`，随 `.workspace-plugin` 离线分发。HTML 需要引用这两个文件；位于子目录的 HTML 应相应调整相对路径。`dev` 会监听 `src/`，因此页面代码和自定义 CSS 放在该目录中。

已有纯 HTML 页面继续直接打包；只有存在 `src/ui.tsx` 时才启用内置 React 构建。使用其他构建工具时，将最终 HTML、JS、CSS 与资源放入 `ui/`，再执行 `pack`。第三方组件及资源应打入插件包，不依赖远程 CDN。

浏览器页面通过 `@workspace/plugin-sdk/web` 的 `invokePlugin<T>(entrypoint, payload)` 调用清单中声明的 WASM 函数。数据库、存储、通知等服务仍在 WASM 中使用原有 `createPluginContext()`；浏览器入口和 WASM 入口分开，React 与 DOM 代码仅放在浏览器入口。组件复用不增加原生权限，独立页面仍沿用现有窗口绑定、入口校验与 CSP。

## 声明式页面与 Widget

不需要独立页面时，WASM 可以直接 `output(UiNode)`，由宿主渲染共享组件。除原有组件外，还支持 `Field`、`Empty`、`GlassSurface`、`LiquidGlassGroup`、`LiquidButton`、`GlassIconButton`、`GlassSwitch`、`GlassSlider`、`Dialog`、`DialogFooter`。

| 组件                                           | 支持的 props                                                |
| ---------------------------------------------- | ----------------------------------------------------------- |
| Field                                          | `label`、`hint`；children 为内容                            |
| Empty                                          | `title`、`description`；children 为操作                     |
| GlassSurface / LiquidGlassGroup / DialogFooter | 通过 children 组合                                          |
| LiquidButton                                   | `text`、`label`；children 可放 Text、Icon                   |
| GlassIconButton                                | `label`、`text`、`variant`、`disabled`；children 可放 Icon  |
| GlassSwitch                                    | `label`、`checked`、`disabled`                              |
| GlassSlider                                    | `label`、`value`、`min`、`max`、`step`、`disabled`          |
| Dialog                                         | `open`、`title`、`description`、`size`（default / compact） |

开关事件包含布尔 `checked` / `value` 与 `fieldId`；滑块事件在提交时包含数值 `value` 与 `fieldId`，当前值也加入表单 `payload.values`。`Dialog` 关闭时立即本地关闭，并向 action 传递 `{ open: false }`；插件应保存关闭状态，再通过 `open: true` 重新打开。`DialogFooter` 仍使用宿主的固定底部布局。复杂组件组合、自定义交互和第三方 UI 使用独立页面完成。

完整可构建示例见 [`plugins/examples/ui-components`](../../plugins/examples/ui-components/README.md)。
