# Overleaf Server + MCP

[English](#english) · [快速启动](#快速启动) · [客户端配置](./doc/project-mcp.md#连接客户端) · [21 个工具及参数](./doc/project-mcp.md#工具和参数)

用 Docker 部署自托管的 Overleaf，在编辑器里为每个项目单独授权。连接 **Codex、Cursor、Claude Code 或 Claude Desktop** 后，你可以让 AI 直接修改 LaTeX 源文件、上传插图、编译项目、排查错误并下载 PDF。

本仓库是 [Overleaf Toolkit](https://github.com/overleaf/toolkit/tree/ff85068956249ad7b9438e771ead729cfe6db56d) 的非官方分支。内置的 MCP（Model Context Protocol）服务随 Overleaf 一起启动，**仅支持 Community Edition 6.4.1**，不适用于 overleaf.com 或 Server Pro。

![编辑器中 History 左侧的 MCP 按钮及当前项目的 Codex 配置预览](./doc/img/project-mcp.png)

## 快速启动

在 Linux 或 WSL2 中准备好 Git、Bash、OpenSSL、Docker 和 Docker Compose。首次部署时运行以下命令。

```sh
git clone https://github.com/hellosteam/overleaf_server.git
cd overleaf_server
bin/init
bin/up -d
```

打开[管理员注册页](http://localhost/launchpad)创建首个账号。登录后，在[项目列表](http://localhost/project)中创建或打开项目。

默认仅监听 `127.0.0.1:80`。如需更换端口，在 `bin/init` 后修改 `config/overleaf.rc` 中的 `OVERLEAF_PORT`，再运行 `bin/up -d`。例如设为 `8088` 后，注册页为 [http://localhost:8088/launchpad](http://localhost:8088/launchpad)。已有配置的实例请跳过 `bin/init`。

[令牌管理](./doc/project-mcp.md#令牌管理) · [编译并下载 PDF](./doc/project-mcp.md#编译并下载-pdf) · [部署文档](./doc/README.md) · [反馈问题](https://github.com/hellosteam/overleaf_server/issues)

---

## English

[简体中文](#overleaf-server--mcp) · [Quick start](#quick-start) · [Tool reference in Chinese](./doc/project-mcp.md#工具和参数)

Run Overleaf with Docker and grant access to individual projects from the editor. Connect **Codex, Cursor, Claude Code, or Claude Desktop** to edit LaTeX files, upload figures, compile the project, diagnose errors, and download the resulting PDF.

This unofficial fork of the [Overleaf Toolkit](https://github.com/overleaf/toolkit/tree/ff85068956249ad7b9438e771ead729cfe6db56d) starts a project-specific Model Context Protocol (MCP) service with Overleaf. **The extension supports self-hosted Overleaf Community Edition 6.4.1 only.** It does not work with overleaf.com or Server Pro.

### Quick start

Install Git, Bash, OpenSSL, Docker, and Docker Compose on Linux or WSL2. For a new installation, run the following commands.

```sh
git clone https://github.com/hellosteam/overleaf_server.git
cd overleaf_server
bin/init
bin/up -d
```

[Register the first administrator](http://localhost/launchpad), sign in, then [create or open a project](http://localhost/project).

The default address is `127.0.0.1:80`. To change the port, edit `OVERLEAF_PORT` in `config/overleaf.rc` after `bin/init`, then run `bin/up -d`. For example, port `8088` puts the registration page at [http://localhost:8088/launchpad](http://localhost:8088/launchpad). Skip `bin/init` if you already have a configuration.

[Deployment guide](./doc/quick-start-guide.md) · [Documentation](./doc/README.md) · [Report an issue](https://github.com/hellosteam/overleaf_server/issues) · [License](./LICENSE)
