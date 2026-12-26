# Overleaf Server · Project MCP

在 Overleaf 编辑器顶部点击 **MCP**，即可为当前项目生成 Codex、Cursor、Claude Code 或 Claude Desktop 的连接配置。项目所有者可创建令牌，随时调整有效期或撤销授权。客户端可使用 21 个工具来管理文件、上传素材、设置主文件、[编译并下载 PDF](./doc/project-mcp.md#编译并下载-pdf) 和查看错误。

本分支基于 [Overleaf Toolkit 6.4.1](https://github.com/overleaf/toolkit/tree/ff85068956249ad7b9438e771ead729cfe6db56d)，扩展适用于 **Community Edition 6.4.1**。社区版请仅限可信用户使用。安装和令牌说明见 [项目 MCP 指南](./doc/project-mcp.md)。

![独立测试实例中的 MCP 按钮及 Codex 配置预览](./doc/img/project-mcp.png)

## 快速启动

在 Linux 或 WSL2 中准备好 Bash、OpenSSL、Docker 和 Docker Compose，首次部署执行以下命令。

```sh
git clone git@github.com:hellosteam/overleaf_server.git
cd overleaf_server
bin/init
bin/up -d
```

首次访问 [管理员注册页](http://localhost/launchpad)，登录后打开项目，在 **History** 左侧找到 **MCP**。默认端口为 80，若已修改 `config/overleaf.rc` 的 `OVERLEAF_PORT`，请使用对应端口。已有配置的实例跳过 `bin/init`。

## Overleaf Toolkit

This repository contains the Overleaf Toolkit, the standard tools for running a local
instance of [Overleaf](https://overleaf.com). This toolkit will help you to set up and administer both Overleaf Community Edition (free to use, and community supported), and Overleaf Server Pro (commercial, with professional support).

The [Developer wiki](https://github.com/overleaf/overleaf/wiki) contains further documentation on releases, features and other configuration elements.


## Getting Started

Clone this repository locally:

``` sh
git clone git@github.com:hellosteam/overleaf_server.git ./overleaf-toolkit
```

Then follow the [Quick Start Guide](./doc/quick-start-guide.md). In this fork, the **MCP** button immediately before **History** creates a revocable credential for one project. Use the matching client tab and keep the copied configuration private. The extension runs on Community Edition 6.4.1 only.


## Documentation

See [Documentation Index](./doc/README.md)


## Contributing

See the [CONTRIBUTING](https://github.com/overleaf/overleaf/blob/main/CONTRIBUTING.md) file.


## Getting Help

Report issues with the MCP extension in [this repository](https://github.com/hellosteam/overleaf_server/issues). For issues that also occur without this extension, see the [upstream Toolkit tracker](https://github.com/overleaf/toolkit/issues).

Users of Server Pro should contact `support@overleaf.com` for assistance.

In both cases, it is a good idea to include the output of the `bin/doctor` script in your message.

