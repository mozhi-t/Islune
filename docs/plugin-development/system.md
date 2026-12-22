# Islune Plugin System 1.0

## 责任边界

插件包定义页面、小组件及配置界面、数据表、搜索字段、事务和资源操作。宿主读取清单，负责安装校验、生命周期、导航容器、窗口隔离、权限和通用服务。增加新插件不需要修改宿主路由、建表脚本或样式。

- `packages/plugin-protocol` 定义清单、权限、消息和系统版本。系统维护者评估兼容性后手动修改 `system.ts`。插件发布、宿主发布和构建脚本均不递增系统版本。
- `packages/plugin-sdk` 提供 `@islune/plugin-sdk`。WASM 代码用 `createPluginContext()`，页面用 `web`，两者通过带有请求 ID 的协议访问宿主。用 `invokePlugin` 调用包内导出的操作。
- 桌面端的 `src/plugin-system` 负责从清单生成入口并承载隔离页面。原生端的 `src/plugin_system` 负责包目录、发布校验和页面资源协议，`src/plugin_system/runtime` 管理 WASM 实例、注册表和宿主函数。
- `database/schema.json`、`settings.json` 和 `widgets.json` 由各插件维护。宿主按声明创建和索引数据，插件用自己的 WASM 过程表达多步事务。详情见[数据与事务](data.md)。

## 版本与界面

清单中的 `version` 是插件作者维护的语义化版本，`systemVersion` 标识目标系统，`apiVersion` 标识通信协议。以下是清单片段。

```json
{
  "systemVersion": "1.0",
  "apiVersion": "1.x",
  "entrypoints": {
    "wasm": "engine.wasm",
    "ui": "ui/index.html",
    "surface": "embedded"
  }
}
```

声明 `contributes.pages` 和对应的侧边栏入口后，已启用的插件可以在主窗口内展示页面。省略 `surface` 时继续使用独立窗口或声明式组件。旧包不会因为来自某个发布者而自动得到嵌入权限。

[小组件声明](widgets.md)描述名称、预览和尺寸。插件在自己的入口中区分页面、小组件和小组件设置，挂载后报告就绪。以下片段展示一段最小的组件逻辑。

```ts
import { embedded, web } from '@islune/plugin-sdk';

const widget = embedded.widget<{ caption?: string }>();
if (widget?.configuring) {
  const input = document.createElement('input');
  input.value = widget.settings.caption ?? '';
  input.oninput = () => embedded.updateWidget({ ...widget.settings, caption: input.value });
  document.body.append(input);
} else if (widget) {
  const count = await web.database.count({ table: 'loans' });
  document.body.textContent = (widget.settings.caption ?? '借阅') + ' ' + count;
}
embedded.ready();
```

示例要求插件已声明 `loans` 表并获得 `storage.own`。完整页面还需要在没有组件上下文时挂载自己的页面。宿主管理组件位置、实例和配置保存，插件负责组件内容、交互、主题适配和背景透明度。

## 独立开发和资源发现

在主仓库执行 `pnpm sdk:kit <空目录>`，或下载 GitHub Actions 中 Plugin SDK 工作流的产物。在开发包根目录按 README 创建插件，无需桌面源码。桌面构建不读取插件目录。插件版本由各发布者维护。

嵌入页面通过 `@islune/plugin-sdk` 的 `surface` 调用服务、文件选择和设置接口。宿主从页面绑定取得调用者身份。WASM 和页面可分别通过 `createPluginContext().resources` 和 `web.resources` 查询资源。

```ts
const providers = await web.resources.discover({ type: 'documents', actions: ['create'] });
```

查询只返回已启用且调用者有权使用的资源。没有可用提供者时应禁用相关操作，存在多个目标时让用户选择。调用时宿主会再次检查权限。

## 权限与性能

宿主从 WASM 实例、独立窗口绑定或嵌入页面来源确定身份。签名和发布目录决定包的发布来源与更新资格。所有来源遵守相同的[权限检查](permissions.md)。跨插件访问须经过资源接口，文件选择结果只在相应页面中短期有效。旧工作区迁移声明由签名包提供。宿主验证签名和历史格式摘要后，在数据库中保存声明。插件不能提交任意 SQL 或替换信任配置。

WASM 模块和已验证的入口可以复用。页面预加载期间推迟写入，切换页面时复用已加载实例。优先使用表的搜索声明，只有在需要自定义结果时才注册 WASM 搜索提供者，避免每次输入重复扫描。用 `system_procedure_timings` 测量注册与连续调用开销，页面首帧和滚动流畅度需要另行测量。
