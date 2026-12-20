# 主页小组件

需要自定义交互和配置页面时，参见 [Islune Plugin System 1.0](system.md) 中的嵌入界面示例。

将 `widgets.json` 放在插件根目录，与 `manifest.json` 同级。下面的组件通过 WASM 的 `render` 入口显示计时器。

```json
{
  "schemaVersion": 1,
  "widgets": [
    {
      "id": "focus-timer",
      "name": "专注计时器",
      "group": "计时",
      "entrypoint": "render",
      "defaultSize": { "w": 4, "h": 2 },
      "minSize": { "w": 2, "h": 2 },
      "maxSize": { "w": 6, "h": 4 },
      "preview": { "value": "25:00", "progress": 40 }
    }
  ]
}
```

- 每个组件的 id 在插件内唯一。发布后保留原 id，已保存的布局依靠它恢复实例。
- w 和 h 分别是网格列数和行数，桌面端最小显示尺寸为 2×2。默认尺寸应在可选的最小和最大尺寸之间。建议同时测试方形、横向和纵向布局。
- group 是组件中心内的分组。preview 是静态示例，可选 value、最多四条文本 rows 和 0 到 100 的 progress。预览不执行插件代码。请填写虚构示例数据。
- CLI 校验文件并将声明合并到安装包的 `manifest.contributes.widgets`，宿主从已验证的贡献表加载。旧版内联声明仍可用，两处不能同时声明组件。可用 `@islune/plugin-protocol/widgets.schema.json` 做编辑器校验。
- 第三方组件运行时收到 `{ widgetId, instanceId, w, h }`，按当前尺寸返回下方的声明式视图。将每个实例的独立状态按 instanceId 区分。组件操作沿用插件的授权范围。

## 声明式视图

```json
{
  "type": "Card",
  "props": { "title": "专注时刻" },
  "children": [
    { "type": "Text", "props": { "text": "25:00", "variant": "display" } },
    { "type": "Button", "props": { "text": "开始" }, "action": { "entrypoint": "start" } }
  ]
}
```

声明式组件：Text、Icon、Button、Badge、Card、List、Progress、Input、Select、Checkbox、Chart、Layout，以及共享库的 Field、Empty、Surface、ActionGroup、ActionButton、IconButton、Switch、Slider、Dialog、DialogFooter。节点仅允许 type、id、props、children、action。props 根据组件白名单检查，拒绝 style、HTML、脚本事件、任意 URL。最多 512 节点、16 层，每个属性不超过 8 KiB。需要其他组件库或自定义界面时可以使用独立页面，详见 [UI 开发指南](ui.md)。

`action.entrypoint` 必须属于 Manifest 中已声明的命令、Widget 或其他扩展入口；payload 是 JSON。输入、选择和复选框的当前值由宿主加入事件 payload。进度 value/max、图表 values/labels 使用结构化数据。主界面始终使用 Core React 组件渲染，不运行插件提供的 JavaScript。

`Input` 设置 `inputType: "number"` 时显示数字步进箭头，并可通过 `min`、`max` 和 `step` 指定范围和步长。输入值仍以字符串传给插件。

插件禁用后其贡献从注册器移除，但 Dashboard 保留组件实例和布局，显示不可用状态；重新启用后恢复。

Core 的 `PluginWidget` 仅在页面和组件可见时每秒刷新；操作后立即重新渲染。出错后停止自动轮询，显示重试入口，避免异常插件持续占用资源。输入使用本地草稿，表单按钮会在 payload.values 中收到以节点 id（缺省使用节点路径）索引的值；输入自身的事件同时包含 fieldId 和 value。
