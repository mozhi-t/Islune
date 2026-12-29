# TypeScript SDK

参见[插件数据与事务](data.md)，了解独立窗口调用、分页、搜索、通知和保留策略。

```typescript
import { createPluginContext, input, output } from '@islune/plugin-sdk';
const context = createPluginContext();
export function render() {
  const records = context.database.select({ table: 'items', limit: 20 });
  output({ type: 'Text', props: { text: `${records.length} 条记录` } });
}
```

SDK 是 Extism 的同步 Host Function 协议封装，不运行后台 JS 事件循环。提供 database、resources、widgets、commands、notifications、events、scheduler、storage、pluginData、settings。请求包含 apiVersion、requestId、operation、payload；宿主从绑定的 WASM 上下文确定插件身份，忽略任何调用方声明的 pluginId。响应 requestId 必须匹配。

CRUD 使用逻辑表名、结构化 where 和 values。select 支持 orderBy 字段、descending、limit（1–1000）；update/delete 必须提供条件。跨插件资源只能通过授权的 Resource API，不可通过表名绕过。

`resources.query({provider, resource, where?, limit?})` 查询提供者已公开的资源；`resources.get({pluginId, resourceType, resourceId})` 通过同一查询协议读取单条。`resources.create({provider, resource, values})` 仅在提供者明确公开 create 且消费方拥有授权时可用。事务也支持创建资源、追加 JSON 数组元素及关联来源，见[跨插件事务](data.md#跨插件事务)。

提供者在 Manifest 中声明 `contributes.resources: [{id, name, type, table, actions: ["read", "create"], fields?}]`。table 必须属于提供者，fields 可以缩小对外可见字段。

通知、事件及调度连接到 Core 服务；宿主尚未连接某服务时返回明确的 `UNSUPPORTED_OPERATION`。SDK 抛出 `PluginApiError`，包含原始 code 和用户可读 message。插件应处理权限撤销、调度不可用及保存错误。

声明式页面通过 `output(UiNode)` 返回，事件通过宿主调用已声明的 WASM 导出。独立 HTML 页面使用无原生权限的插件窗口；令牌绑定宿主窗口标签，不能自行选择其他插件身份。

浏览器组件入口 `@islune/plugin-sdk/ui` 完整导出宿主 `@islune/ui`，包括 HeroUI v3 控件、Sheet、日期与时间选择、多选下拉列表、菜单、颜色选择及相关类型；样式入口为 `@islune/plugin-sdk/ui/styles.css`。独立页面根节点使用 `PluginUIProvider` 初始化通知和确认弹窗。`@islune/plugin-sdk` 的 `invokePlugin` 负责调用已声明的 WASM 入口。主程序与官方插件的通用组件统一采用 HeroUI；新增或修改组件前须通过 HeroUI React MCP 查阅官方文档和示例。第三方独立插件的自定义界面能力保留，详见 [UI 开发指南](ui.md)。这些浏览器入口不要导入 WASM 逻辑文件。

完整核对覆盖全部宿主 UI 源文件：呈现组件、原生控件、页面样式以及 icons/charts/editor/whiteboard/grid 五类按需入口均已开放。逐项来源见 [UI 开放清单](ui-inventory.md)。运行 `pnpm audit:ui` 会发现新界面、视觉结构变化和未迁入公共库的桌面 CSS。

使用 `createPluginContext().pluginData` 或 `web.pluginData` 读写[专属数据文件夹](data.md#专属数据文件夹)。可申请同步，查询用户的决定和本机下载方式，或按需下载单个文件。

## 查询参考汇率

桌面端所有已启用且获得 [`storage.own` 授权](permissions.md)的插件都可以在嵌入式页面和小组件中调用 `surface.exchangeRates.latest()`。宿主按当前页面或小组件检查权限，插件的发布者和 ID 前缀不影响访问。

```ts
import { surface } from '@islune/plugin-sdk';

async function quoteInCny(usd: number) {
  const rates = await surface.exchangeRates.latest();
  const quote = rates.CNY;
  if (!quote) return;
  return { amount: usd * quote.rate, date: quote.date };
}
```

返回的 `ExchangeRateTable` 以币种代码为键。`rate` 表示 1 美元可兑换的目标货币数量，`date` 是该报价的参考日期（`YYYY-MM-DD`）。目前查询 CNY、EUR、GBP、HKD、JPY 和 KWD，USD 自身的换算系数为 1。个别币种可能缺失。网络失败、没有有效报价或权限被撤销时，请求会被拒绝。调用方应处理这些情况，保留原币金额并提示用户。

宿主向 Frankfurter 请求固定的公开汇率表，不转发插件参数。不同插件共用进行中的请求，完整结果在内存中缓存 6 小时。预加载页面会等到实际打开后再发起请求。使用旧版 SDK 时，可通过 `surface.service({ operation: 'exchangeRates.latest', payload: {} })` 读取同一份数据。
