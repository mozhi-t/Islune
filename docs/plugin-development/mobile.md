# 同一插件适配桌面和手机

桌面和 Android 共用一个 `.islune-plugin`、同一组 WASM 命令、数据库命名空间和权限。优先让共用界面自然换行，只有交互发生变化时才切换组件或整页。选择方式时可参考下面的例子。

| 情形                                       | 接入方式         | 需要修改的内容                                      |
| ------------------------------------------ | ---------------- | --------------------------------------------------- |
| 普通表单、设置、列表                       | 共享组件自动适配 | 引入 SDK 和样式，去掉固定最小宽度                   |
| 手机需要收起侧栏、改变按钮或详情的打开方式 | 局部适配         | 使用 `DeviceView`、`getPluginDevice()` 或设备选择器 |
| 同一功能的手机与桌面操作顺序不同           | 独立入口         | 提供手机 HTML，声明 `mobileUi` 或 `mobilePath`      |

## 共享组件

保存、确认、删除等操作使用共享的 `Button` 或 `IconButton`。手机端将普通操作按钮显示为 `outline`，其中 `primary` 使用主题色文字，`danger` 使用危险色文字。导航、菜单、搜索结果和列表项请指定 `variant="ghost"`。这些控件及使用其他语义角色或 `aria-pressed` 的选择控件保留原样。插件仍可用 `outlineTone` 指定线框按钮的文字颜色。更新 SDK 后重新打包插件，已安装的旧包会继续使用打包时的控件样式。

```tsx
import { Button, PluginUIProvider } from '@islune/plugin-sdk/ui';
import '@islune/plugin-sdk/ui/styles.css';

export function Page({ save }: { save: () => void }) {
  return (
    <PluginUIProvider>
      <div className="form-actions">
        <Button onClick={save}>保存</Button>
      </div>
    </PluginUIProvider>
  );
}
```

在页面 HTML 添加 `<meta name="viewport" content="width=device-width, initial-scale=1" />`。Android 宿主在应用脚本运行前标记手机页面。手机上，控件会扩大点击区域，工具栏可换行，标签栏和宽表格可横向滚动。宽度不超过 640 CSS 像素时，`.form-grid`、`.split-view` 和 `.settings-layout` 转为单列。插件自定义画布、固定定位面板及第三方组件需自行处理窄屏。主页组件的空间取决于卡片大小，单独设计卡片内排版。

Android 会把用户选择的明暗模式、主题色和辅助功能偏好传给插件页与主页组件。自绘控件可以用 `var(--accent)` 表示强调色，`var(--accent-foreground)` 表示其上的文字，`var(--accent-soft)` 表示浅色选中背景。宿主会按当前模式调整颜色对比度，请勿固定使用白色按钮文字。

数字输入可从 `@islune/plugin-sdk/ui` 导入 `NumberStepper`。同一组 `value`、`step`、`minValue` 和 `maxValue` 在桌面使用上下箭头，在手机使用两侧的减号与加号。窄屏表单中请给它留出足够的数字显示空间，避免把金额和币种挤在同一行。

## 不提供网页的插件

只通过 WASM 提供界面的插件也能在 Android 上添加设置。在 `contributes.settings` 中声明调用入口，或在插件根目录提供 `settings.json`。插件启用后，从主页搜索「插件名设置」或打开「设置 → 插件管理 → 管理 → 插件设置」。宿主会使用与桌面端相同的设置面板，调用已登记的入口，处理字段校验与保存。声明设置不要求同时声明页面。

## 按设备切换部分界面

```tsx
import { DeviceView, getPluginDevice, usePluginBack } from '@islune/plugin-sdk/ui';

function Toolbar({ closeDetails }: { closeDetails: () => boolean }) {
  usePluginBack(closeDetails);
  return <DeviceView desktop={<Sidebar />} mobile={<DrawerTrigger />} />;
}

const compact = getPluginDevice() === 'mobile';
```

`DeviceView` 只挂载当前设备的子树。把数据和保存逻辑放在两种排版共用的上层。`usePluginBack` 的处理函数同步返回 `true` 表示已处理本次返回，例如从详情回到列表。在历史记录这类子页面中，使用 `usePluginBack(closeHistory, { capture: true })` 可优先于父页面处理。返回 `false` 时由后续处理函数或宿主继续处理。勿在每次渲染时注册额外的全局监听器。

设备值为 `desktop` 或 `mobile`。Android 横屏仍为 `mobile`，窄桌面窗口仍为 `desktop`。CSS 可用 `:root[data-islune-device='mobile'] .my-toolbar` 覆盖默认样式，再用媒体查询响应可用宽度。开发环境未提供设备标记时 SDK 按桌面处理。

## 从搜索打开内嵌页面

Android 搜索可以显示插件清单中注册的命令、应用和内容。执行命令时，宿主按桌面端的格式调用对应的 WASM 导出。如果返回值包含本插件已注册的 `pageId`，Android 会打开该页面。使用 `surface: "embedded"` 的页面在报告就绪后，可通过 `usePluginLaunch` 接收命令 ID 或搜索结果的 `payload`。普通链接不触发命令。

```tsx
import { usePluginLaunch } from '@islune/plugin-sdk/ui';

usePluginLaunch(({ command, payload }) => {
  if (command === 'library.new') openNewItem();
  if (payload) showResult(payload);
});
```

快速收集沿用数据库中的 `capture` 事务。插件需要声明该事务，并获准保存自身数据。来自 Android 分享菜单的纯文本由用户预览并确认后才会写入插件。

## 独立入口

在现有 `manifest.json` 合并以下字段。若只需覆盖某一页，仅在该页增加 `mobilePath` 即可。

```json
{
  "entrypoints": {
    "wasm": "engine.wasm",
    "ui": "ui/index.html",
    "mobileUi": "ui/mobile.html"
  },
  "contributes": {
    "pages": [
      {
        "id": "library",
        "name": "资料库",
        "path": "ui/index.html",
        "mobilePath": "ui/library-mobile.html"
      }
    ]
  }
}
```

Android 优先使用当前页面的 `mobilePath`，接着使用插件级 `entrypoints.mobileUi`。两者都没有时，使用页面在 `ui/` 下的 `path` 或默认 `entrypoints.ui`。桌面继续读取原入口。手机 HTML 路径相对于插件根目录，文件必须随包提供。保留默认 UI 入口以供桌面和旧宿主使用。已声明却缺少的文件会导致安装失败。

CLI 构建 `src/ui.tsx` 和可选的 `src/ui.mobile.tsx`。后者输出 `ui/plugin-ui.mobile.js`，引入 CSS 时同时输出 `ui/plugin-ui.mobile.css`。在手机 HTML 里引用对应文件。

```html
<meta name="viewport" content="width=device-width, initial-scale=1" />
<link rel="stylesheet" href="./plugin-ui.mobile.css" />
<div id="root"></div>
<script type="module" src="./plugin-ui.mobile.js"></script>
```

使用内嵌页面的插件如声明了插件级手机入口，还应在该入口处理组件显示及配置请求。只切换个别全屏页面时使用页面级 `mobilePath`，避免影响共用组件入口。

## 官方插件的手机页面

以下四个插件在 `manifest.json` 声明 `entrypoints.mobileUi`。手机从 `ui/mobile.html` 载入 `src/ui.mobile.tsx` 编译的文件，桌面继续使用 `src/ui.tsx`。两个入口共享存储、命令和编辑逻辑。可复用输入框、按钮和主页小组件，导航、工具栏和插件设置面板由各自的入口编排。手机设置面板单独安排输入区与保存操作，笔记的历史快照显示为可勾选的列表。选项校验、恢复默认值和删除确认与桌面共用。白板只声明桌面平台。

| 插件                                                                                                     | 手机页面                                                                                   |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| [笔记](https://github.com/mozhi-t/Islune-plugins/tree/dev/plugins/official/notes/src/mobile)             | 目录侧栏覆盖正文，选区保留在编辑器内，底部悬浮工具栏提供段落、文字、颜色、插入和表格操作。 |
| [任务清单](https://github.com/mozhi-t/Islune-plugins/tree/dev/plugins/official/task-list/src/mobile)     | 侧栏切换分类。全屏编辑器将日期、重复和提醒放在可滚动的表单里，保存操作独立于滚动区域。     |
| [碎片笔记](https://github.com/mozhi-t/Islune-plugins/tree/dev/plugins/official/fragments/src/mobile)     | 标签从侧边滑入，正文列表保留阅读位置，编辑时单独显示输入区。                               |
| [订阅管理](https://github.com/mozhi-t/Islune-plugins/tree/dev/plugins/official/subscriptions/src/mobile) | 概览、续费、日历和编辑表单分别组织，金额、货币和周期可在窄屏操作。                         |

运行官方插件仓库的 `pnpm test:e2e mobile.spec.ts --workers=1`。测试从实际手机入口构建页面，测试数据只注入隔离的测试包。用系统 WebView 进一步检查中文输入法、原生选区菜单、系统返回、侧栏和横竖屏切换。

## 发布与验证

- 默认支持两个平台。暂不支持手机时，清单顶层写 `"platforms": ["desktop"]`。平台数组不能为空或重复。对应的官方目录条目需要与清单一致。手机本地安装也会检查平台。
- 设备类型只控制界面选择。文件、资源、通知和插件数据仍需各自权限。Android 通过系统选择器交换文件，插件拿到的是一次性句柄。不要存储句柄或把它当作磁盘路径使用。
- 在同一包中测试窄桌面、手机竖屏、横屏和软键盘。依次检查内部返回、弹窗关闭、保存后重开、主题切换和主页卡片。先用独立测试数据验证，再发布带有正确版本和签名的安装包。

可运行的双入口示例见[组件测试插件](../../plugins/examples/mobile-ui)。
