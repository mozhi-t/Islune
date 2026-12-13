# 搜索、命令、页面与设置贡献

清单的 `contributes.commands`、`pages`、`settings`、`search` 在启用后进入宿主贡献注册表，停用或卸载后立即移除。命令面板读取此注册表，不依赖主程序预编译第三方代码。所有调用均重新检查插件是否启用，宿主身份不会由插件输出决定。

命令声明 `id`、`name` 和 WASM 导出函数 `entrypoint`。用户在命令面板选择后，宿主传入 JSON `null` 并调用该函数。操作成功后刷新内容和可见组件；失败显示当前插件的错误，其他命令仍可使用。`shortcut` 是供宿主展示的清单元数据；首版通过命令面板执行，不为第三方声明注册系统级快捷键。

页面可声明 `entrypoint` 返回白名单 `UiNode`，或通过 `entrypoints.ui` 在独立隔离窗口中展示复杂页面。设置贡献需要声明 `entrypoint` 返回 `UiNode`，使用 SDK `context.settings` 保存插件自身设置。按钮等事件仍只可调用清单允许的入口。官方界面会显示插件页面、插件设置入口；侧边栏入口需额外声明 `sidebar` 并引用同一插件的 `pageId`。

搜索提供者声明：

```json
{
  "pages": [{ "id": "history", "name": "记录", "entrypoint": "render_history" }],
  "search": [{ "id": "history-search", "name": "记录搜索", "entrypoint": "search_records" }]
}
```

导出函数同步读取 `SearchProviderRequest`，返回 `SearchProviderHit[]`，不要返回完整 `SearchResponse`：

```ts
import {
  input,
  output,
  type SearchProviderRequest,
  type SearchProviderHit,
  type Json,
} from '@workspace/plugin-sdk';

export function search_records() {
  const { query, limit } = input<SearchProviderRequest>();
  // 使用自身数据库进行真实查询，按 query 过滤，最多返回 limit 条。
  const hits: SearchProviderHit[] = findOwnRecords(query)
    .slice(0, limit)
    .map((row) => ({
      id: row.id,
      title: row.title,
      excerpt: row.summary,
      pageId: 'history',
      payload: { resourceId: row.id },
    }));
  output(hits as unknown as Json);
}
```

`findOwnRecords` 表示插件自身查询函数，SDK 不提供同名内置 API。完整可运行实现见 Focus Timer 的 `search_sessions`。提供者只能指向本插件已声明的页面，不能指定其他插件身份、路由、URL 或原生命令。宿主限制标题 200 字符、摘要 500 字符、ID 256 字符、定位数据 8KiB，每个提供者最多 10 条，并去重、拒绝多余字段。

宿主 `search_all` 合并官方 FTS/中文短词搜索与第三方提供者结果，分别返回 `results` 和 `failures`。同时运行最多一批插件搜索，每批最多 16 个提供者，启动新提供者的总预算为 3 秒；正在执行的入口仍受 Extism 的 2 秒超时、fuel 和内存限制。超过预算、格式错误或执行失败会显示部分失败提示，保留已成功返回的结果。首次加载 WASM 的编译时间另计。插件提供者应快速返回有限数据，避免在每次关键词变化时执行大量操作。

安装包构建通过只能证明 WASM 与清单可生成。实际宿主搜索、设置保存、权限撤销和重启持久化由原生测试覆盖，需要完整 Rust/MSVC 或 Linux/macOS 工具链后执行，不能用浏览器预览替代。
