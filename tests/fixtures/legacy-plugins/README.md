# 旧版数据测试夹具

这里冻结的是引入独立插件包之前的内置实现，仅供 Rust 单元测试构造和读取旧版工作区，验证备份、升级、同步和旧数据兼容性。正式应用和 SDK 均不编译这些模块。现行规则和数据声明在 Islune-plugins 各自的插件目录中。使用 ISLUNE_TEST_PLUGINS 运行 external_resource_actions_run_inside_the_plugin 来验证实际 WASM 包。
