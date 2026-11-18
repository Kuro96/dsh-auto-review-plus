# 验证说明

## 已知事件

打开 DSH 的“插件”导航时曾发生设备重启，直接原因尚未确定。0.1.3 的客户端入口保持隔离。原 0.1.1 安装包仍含自定义设置界面。

## 自动化测试

测试覆盖温度诊断、状态码冲突、并发探测、取消、权限默认值、审查守卫、包内容及 DSH Loader。Loader 测试使用脚本化模型响应，验证工具执行与审查请求的温度序列。

在安装了兼容 DSH 版本的源码仓库中运行：

```sh
mkdir -p build
npm pack --pack-destination build
DSH_TEST_RUNTIME=/path/to/@deepseek-ai/dsh npm test
```

发行包不包含测试夹具；测试命令要求从源码仓库运行。

## 验证边界

隔离测试覆盖实际 DSH Loader 和工具执行管线。脚本化模型测试验证响应格式和失败路径；真实模型与设备上的表现需要另行验证。

实验性的自动审查可能误判。获准动作使用 Full access。运行中卸载 Auto reviewer 可能将活跃 Auto 会话切换到 Full access。
