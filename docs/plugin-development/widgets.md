# 声明式 Widget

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
