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

## 连接 AI 客户端

1. 以项目所有者身份打开编辑器，点击 **History** 左侧的 **MCP**，选择客户端。
2. 填写令牌名称，设置有效期，点击 **创建令牌** → **复制配置**。关闭弹窗或继续创建前，请先保存当前配置。
3. 将配置合并到弹窗提示的文件中，重新加载客户端。Claude Desktop 还需要 Node.js 和 npx。

连接后，可以让支持保存本地文件的客户端试试这个任务。

> 请找出当前项目的主文件并编译。成功后把 PDF 保存到工作区，命名为 `paper.pdf`。如果编译失败，请指出日志中的第一个错误和对应的文件，先不要修改源码。

### 令牌与权限

**每枚令牌只对一个项目有效，可调用全部 21 个工具，包括写入和删除文件。** 请仅向可信用户开放社区版，只授权可信客户端，切勿把含令牌的配置提交到 Git。

每个项目最多同时保留 20 枚有效令牌。令牌默认 90 天后过期，也可以自定义到期时间或选择永不过期。项目所有者可在 **管理令牌** 中调整有效期或撤销授权。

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

### Connect an AI client

1. Open the editor as the project owner. Click **MCP** to the left of **History** and select your client.
2. Name the token, set its expiration, then click **创建令牌** (Create token) and **复制配置** (Copy configuration). Save the configuration before closing the dialog or creating another token.
3. Merge the configuration into the file shown in the dialog and reload your client. Claude Desktop also requires Node.js and npx.

Try this with a client that can save local files.

> Find the main document and compile it. If the build succeeds, save the PDF as `paper.pdf` in my workspace. If it fails, report the first error in the log and the affected file. Leave the source unchanged.

### Tokens and permissions

**Each token grants access to all 21 tools for one project, including file writes and deletions.** Restrict Community Edition to trusted users, authorize only trusted clients, and keep credentials out of Git.

A project can have up to 20 active tokens. Tokens expire after 90 days by default. You can choose a different expiration date or set a token to never expire. The project owner can change expiration dates or revoke tokens under **管理令牌** (Manage tokens).

[Deployment guide](./doc/quick-start-guide.md) · [Documentation](./doc/README.md) · [Report an issue](https://github.com/hellosteam/overleaf_server/issues) · [License](./LICENSE)
