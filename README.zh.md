# 自动审查 Plus

> **安全提示：** 打开“插件”导航时曾发生设备重启，原因仍在调查。0.1.3 继续隔离自定义设置界面；原 0.1.1 安装包仍含该界面。

[English](README.md) | 中文

第三方 DSH 插件：逐调用审查工具动作，自动适配拒绝 `temperature: 0` 的模型，并支持新建顶层会话默认使用自动审查。

## 兼容版本

`0.1.3` 版本面向 DSH `0.2.2-rc.1` 和 Node.js 24.9 及以上版本。DSH 包由宿主作为外部 peer 提供。本包使用独立的 npm 包名和 Cordis 配置行 `auto-review-plus`。

Auto 在模型授权后使用完全主机访问权限。审查模型可能误判，每个被审查工具调用会增加一次模型请求。原生工具和 PTC 内层工具调用经过审查；PTC 程序中的直接 Node 操作仍处于审查范围之外。

## 安装

Auto 是独占的权限提供方。在运行中卸载 Auto reviewer 会将其活跃 Auto 会话切换为 Full access。替换时须保护活跃会话，并在交接后核对权限。通用的在线交接流程尚未发布。

构建并打包本仓库：

```sh
mkdir -p build
npm pack --pack-destination build
```

当 profile 没有其他 Auto 提供方时，可通过 profile 启动器安装 tarball：

```sh
dsh plugin --profile web add /absolute/path/dsh-auto-review-plus-0.1.3.tgz
```

安装后核对 DSH 插件管理结果和所选权限。

## 新会话默认值

插件将 `defaultForNewSessions` 默认为 `true`。通过本插件自己的配置行更改：

```yaml
- id: auto-review-plus
  config:
    defaultForNewSessions: true
```

0.1.3 隔离了插件页面上的自定义控件。可通过上述 profile patch 配置该选项。DSH `0.2.2-rc.1` 的核心默认权限选择器是独立设置；本插件开关负责新会话的 Auto 默认覆盖。

默认策略在新建顶层会话的核心权限初始化前应用。已记录的 setup 权限、恢复会话、seed 会话和子会话保留其权限。创建后的手动权限切换继续生效。已经存在的空白会话也属于已有会话。

## 审查请求的数据

每次审查使用当前会话选择的提供方和模型。请求包含工作目录、保留的用户及项目指令、相关工具 schema，以及历史和待执行工具调用的参数。这些内容可能包含敏感信息。启用 Auto 前，请核对提供方的数据处理和保留政策。

## 温度恢复

每个路由首次使用 `temperature: 0`。收到明确的不支持参数或仅支持默认值的响应时，同一个冻结评审省略该字段后重发一次。同一存活 Session、提供方与模型的后续评审保持省略。并发首次调用共享能力探测，每个调用保留独立的授权决策。重新创建 Session 或插件后，偏好重置。

插件优先使用适配器提供的结构化失败码和 HTTP 状态，并严格匹配直接的提供方诊断。已有鉴权、限流、传输和服务端失败码保持失败行为。传输丢弃状态时，检测范围受限于其暴露的直接诊断文本；不同的原始 HTTP 响应可能因此无法区分。兼容性重发失败会返回 `AUTO_REVIEW_FAILED`。

## 开发测试

在源码仓库中，针对已安装的 DSH 运行时执行：

```sh
mkdir -p build
npm pack --pack-destination build
DSH_TEST_RUNTIME=/path/to/@deepseek-ai/dsh npm test
```

Loader 测试需要 `build` 中的安装包。npm 发行包不包含测试夹具；请在源码仓库中运行测试。测试解析器加载宿主的 peer 包。构建将通过语法检查的源模块复制到发行用 `lib` 目录。

## 许可与来源

MIT。审查器基于官方 Auto review 实现，来源和改动范围见 [NOTICE](NOTICE.md)。
