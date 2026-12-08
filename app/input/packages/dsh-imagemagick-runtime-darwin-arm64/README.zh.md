# 汇作 ImageMagick 封面原生运行时

[English](README.md) | 中文

使用 Apple 工具链从登记的原始源码重新编译 arm64 ImageMagick 7.1.2-34，部署目标为 macOS 13.0。PNG、JPEG 和用于中日韩文字渲染的 FreeType 均静态链接，zlib、libc++ 与 libSystem 由 macOS 提供。所有静态依赖都按 13.0 目标重新编译，Mach-O 头未经修补。

通过 argv 参数数组调用 bin/magick，显式指定已存在的中文字体路径。集成方 Host 负责核对源文件身份、隔离输出、处理取消与失败，并验证最终图像。

当前 Mac 已通过原中文横竖封面、PNG/JPEG 往返和迁移到含空格中文路径的测试。五幅图像解码后均与此前签收的输出完全一致。本次输入尚未在 macOS 13 实机上执行，也未完成最终 App 集成、签名、公证、安装和视频卡验收。其状态为 PRE_SIGN_INPUT_NOT_FINAL，仅带链接器临时签名。

本软件部分基于 Independent JPEG Group 的工作，并按 FreeType License 使用 FreeType Project。完整原始声明见 licenses/。现有产品字体继续适用各自的 OFL 条款。分发审查仍待办理。
