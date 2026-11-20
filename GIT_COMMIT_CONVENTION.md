# Islune Git 提交规范

## 提交格式

```
type(scope): 中文描述
```

只写标题，不写正文，标题一行把本次改动说清楚。

## 格式规则

1. `type` 与 `scope` 全小写，括号、冒号均为半角符号
2. 括号紧跟 `type`，冒号后跟一个空格：`feat(ui): 新增…`
3. 描述以动词开头（新增、修复、优化、重构、拆分、移除、补充），结尾不加句号
4. 描述用中文，组件名与技术名词保留英文（Button、LRU、WebView、Tauri）
5. 标题建议在 50 个字以内，关键信息放在前半句
6. 不写正文；若一行说不清，说明提交太大了，应当拆分

## type 类型

| type | 含义 | 常用动词 |
|------|------|----------|
| feat | 新功能、新能力 | 新增、接入 |
| fix | 缺陷修复 | 修复、解决 |
| opt | 体验、性能、视觉等可感知的优化 | 优化 |
| refactor | 项目结构与代码结构调整：拆分/合并文件、重划分模块职责、目录重组、重命名，不改变外部行为 | 拆分、合并、抽取、重组、重命名 |
| docs | 文档变更 | 补充、修订 |
| chore | 构建、依赖、配置、工程杂务 | 升级、配置、清理 |

## scope 范围

| scope | 对应位置 |
|-------|----------|
| desktop | apps/desktop（Rust 后端与前端整体） |
| desktop/模块名 | desktop 内更精确的模块，如 desktop/settings、desktop/tray、desktop/plugin |
| ui | packages/ui |
| plugin-sdk | packages/plugin-sdk |
| plugin-protocol | packages/plugin-protocol |
| plugin-cli | packages/plugin-cli |
| repo | 根目录、工程配置、CI、依赖、skills |

- 改动落在哪个包就用哪个 scope
- 需要精确到模块时，用半角斜杠连接包名和模块名，格式为 `包名/模块名`
- 横跨多处时选影响最大的一个；全仓性事务用 repo
- 以后新增顶层目录，直接用目录名作为新 scope

## 标题写法

没有正文，标题必须自足：

- 写清「改了什么」+「效果/目的」：`修复展开按钮首次无法拖动的问题` ✅，`修复一个按钮问题` ❌
- 一个提交只做一件事：标题里出现「以及」「和」连接两件不相干的事时，拆成两个提交
- 避免空泛词单独出现：更新、修改、调整、处理、完善——不带具体对象等于没说

## 示例

正确：

```
feat(ui): 为提示框新增撤回操作
fix(ui): 修复展开按钮首次无法拖动的问题
opt(desktop): 优化插件页切换的内存占用
opt(desktop/settings): 优化设置页按钮的描边和阴影
refactor(desktop): 拆分插件注册表模块，按职责划分为多个文件
chore(repo): 升级 Tauri 至 2.9
```

错误（均为历史提交中的实际问题）：

```
feat (ui): …            括号前多了空格
opt(ui) :…              冒号前多了空格、冒号后缺空格
feat :新增一些skills     缺 scope（应为 repo），且「一些」空泛
```
