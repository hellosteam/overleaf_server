# 项目 MCP 指南

本扩展为 Overleaf Community Edition 6.4.1 的每个项目提供独立的 MCP 地址。项目所有者可通过编辑器工具栏的 **MCP** 按钮授权。接入后可先让客户端「列出当前项目的文件，告诉我主文件路径，先不要修改任何内容」。

## 连接客户端

1. 按 [快速启动](../README.md#快速启动) 完成部署。用项目所有者的账号登录，在浏览器中打开项目。升级后已打开的页面需要刷新。
2. 点击 **History** 左边的 **MCP**，选择客户端。预览中的 `<TOKEN>` 是占位符。展开权限区可查看全部 21 个工具。
3. 为令牌起一个便于识别的名称，例如「笔记本 Codex」。选择有效期，点击 **创建令牌**，再点击 **复制配置**。即使预览中令牌被遮盖，复制的配置也包含完整密钥。
4. 按下表合并配置，保留其他 MCP 服务。重新加载客户端，确认它能列出 21 个工具。
5. 如需给其他客户端或设备授权，先保存当前配置，再点 **再创建一个令牌**。选择客户端，为新令牌单独设置名称和有效期。上一枚令牌继续有效，但无法再查看它的密钥。

| 客户端 | 配置位置 | 接入方式 |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/mcp/) | `~/.codex/config.toml` | 添加 TOML 配置段。同名服务请更新已有段落。 |
| [Cursor](https://cursor.com/docs/context/mcp) | `~/.cursor/mcp.json` | 合并 `mcpServers` 下的项目条目，在 MCP 设置中启用。 |
| [Claude Code](https://code.claude.com/docs/en/mcp) | 本地工作区的 `.mcp.json` | 合并 `mcpServers`，使用 HTTP 连接。请将含令牌的文件排除在版本控制之外。 |
| Claude Desktop | 开发者设置中的 `claude_desktop_config.json` | 需要 Node.js 和 npx。配置使用 [mcp-remote](https://github.com/punkpeye/mcp-remote) 0.19.1 将本地标准输入输出转为 HTTP，首次使用会下载此依赖。 |

地址由当前页面的协议、主机、端口和项目 ID 拼成，格式为 `/mcp/<projectId>`。客户端需要能访问该地址。默认只监听本机回环地址，另一台电脑上的 `localhost` 指向那台电脑自身。若服务用域名对外提供，请使用 HTTPS，并只允许可信用户访问。社区版的 LaTeX 编译[缺少用户间的沙箱隔离](https://github.com/overleaf/overleaf#community-edition)。

## 令牌管理

- 每个令牌授予一个项目的完整 21 项权限，包含写入、删除、编译和下载。建议每个客户端分别创建。
- 默认有效期为 90 天。可以选择 7、30、90、365 天，输入自定义天数，或按浏览器本地时区指定未来的日期和时间。选择 **永不过期** 后令牌不会自动失效，请在不再使用时手动撤销。
- 展开 **管理令牌** 可以查看和修改现有令牌的有效期。按天设置时从保存时刻重新计算，每天按 24 小时计。修改后原有客户端配置继续生效。升级本身不会改变现有令牌的到期时间。
- 令牌到期或撤销后，新请求立即失效。已经开始的编译可能继续完成。已失效的令牌无法续期，请创建新令牌并替换客户端配置。
- 每位所有者每个项目最多同时持有 20 个有效令牌，包含永不过期的令牌。服务器在 MongoDB 的 `projectMcpTokens` 集合中保存令牌摘要和管理信息。关闭弹窗后无法从服务端取回明文。
- 每次调用都会检查项目归属、账号和项目状态。网页会话只能管理令牌，MCP 调用需要 HTTP `Authorization: Bearer …`。不要将真实配置粘贴进聊天、工单或 Git 仓库。

## 工具和参数

路径区分大小写，使用相对项目根目录的路径，例如 `chapters/intro.tex`。同一目录不覆盖同名文件。先读取最新 ID 和版本，再执行改动。

| 工具 | 使用说明 |
| --- | --- |
| `project_list_files` | 列出文件、文件夹、ID、主文件路径和主文档 ID。 |
| `project_read_file` | 传入 `path` 读取实时文本、`documentId` 和 `version`。 |
| `project_load_file` | 加载 1 MiB 以内的文本、图片或 PDF，渲染效果取决于客户端。 |
| `project_download_file` | 按 `offset` 和 `maxBytes` 下载 Base64 数据。后续分块携带 `expectedFileId` 和 `expectedRevision`，直到 `eof`。 |
| `project_create_file` | 在已有目录下用 `path` 和 `content` 新建文本文件。 |
| `project_write_file` | 提交完整 `content`、`path`、`expectedDocumentId` 和 `expectedVersion`。遇到冲突先重新读取并合并。 |
| `project_create_folder` | 在已有目录下创建一层文件夹。 |
| `project_rename_file` | 传 `path`、`expectedFileId` 和 `newName`，不会自动修改 LaTeX 引用。 |
| `project_rename_folder` | 传 `path`、`expectedFolderId` 和 `newName`。 |
| `project_delete_file` | 传 `path` 和 `expectedFileId`。删除主文件前先切换主文件。 |
| `project_delete_folder` | 传 `path` 和 `expectedFolderId`。非空文件夹须显式设置 `recursive=true`，不能删除包含主文件的目录。 |
| `project_upload_file` | 传 `path` 和 `contentBase64`，最多 1 MiB。 |
| `project_begin_upload` | 传 `path` 和 `sizeBytes`，获取 `uploadId` 和分块大小。 |
| `project_upload_chunk` | 传 `uploadId`、`offset` 和 `contentBase64`，按返回的 `nextOffset` 继续。 |
| `project_complete_upload` | 用 `uploadId` 完成上传。总字节数和目标路径会再次检查。 |
| `project_cancel_upload` | 用 `uploadId` 取消未完成的上传。 |
| `project_set_main_file` | 用 `path` 和 `expectedDocumentId` 设置已有的主文档。 |
| `project_compile_pdf` | 用当前主文件和编译器启动编译，返回 `jobId`。 |
| `project_get_compile_status` | 用 `jobId` 轮询。任务结束后检查 `compileStatus`。有 PDF 时会返回浏览器链接 `pdfUrl` 和令牌下载路径 `downloadPath`。 |
| `project_get_compile_log` | 返回日志尾部和诊断信息。省略 `jobId` 时使用该令牌最近一次编译。 |
| `project_download_pdf` | 用同一令牌和 `jobId` 下载该次编译生成的 PDF。可指定 `offset` 和 `maxBytes`。 |

项目目录内单个文件的上传和下载上限为 100 MiB，每块最多 1 MiB。上传空闲 15 分钟后失效。编译信息最多保留 30 分钟，日志尾部最多 64 KiB。上传会话和编译任务与令牌绑定，Web 进程重启后需要重新开始。已写入的文件和令牌管理信息由 Overleaf 持久化。

## 编译并下载 PDF

可以对支持保存文件的 AI 客户端说「请编译当前项目，把这次生成的 PDF 下载到工作区并命名为论文.pdf。如果编译失败，请给出日志中的首个错误。」

1. 调用 `project_compile_pdf` 获取 `jobId`，按返回的 `pollAfterMs` 间隔调用 `project_get_compile_status`。
2. 等待任务完成，检查 `compileStatus`。若没有生成 PDF，请用 `project_get_compile_log` 查看错误。有 `downloadPath` 时即可下载。
3. 调用 `project_download_pdf`，传入 `{"jobId":"本次任务编号"}`。每次将返回的 `contentBase64` 单独解码，按顺序追加到本地二进制文件。若 `eof` 为 `false`，把 `nextOffset` 作为下一次的 `offset`，保持 `jobId` 不变。默认每块 64 KiB，`maxBytes` 最大为 1 MiB。最后核对文件长度是否等于 `sizeBytes`。

能直接发送 HTTP 请求的客户端也可以将 `downloadPath` 拼到 Overleaf 站点根地址，使用同一 MCP 令牌作为 Bearer 凭据发送 GET 请求，一次获取完整的 `application/pdf` 响应。此方式无需将 PDF 的 Base64 内容放进模型上下文。不要将令牌写入 URL。

两种下载方式都只接受发起编译的项目和令牌，且无需浏览器登录。若编译缓存已清除、任务过期或只有网页手动编译的结果，请用 `project_compile_pdf` 重新编译。项目目录中已经存在的 PDF 仍使用 `project_download_file`。

## 运维与测试

- `bin/docker-compose` 为 CE 6.4.1 加载 `lib/docker-compose.mcp.yml`。容器将 `mcp/` 只读挂载，启动时在容器内挂接 Web 路由并编译编辑器模板。宿主机无需另装 Node.js 来运行服务。
- 首次启用或更改挂载后执行 `bin/up -d`。若要停用，在 `config/overleaf.rc` 中设置 `OVERLEAF_MCP_ENABLED=false`，然后执行 `bin/up -d`。停用不会清除令牌记录，需要永久失效的令牌应先撤销。
- 如果看不到按钮，请确认版本、刷新页面并检查 `bin/docker-compose ps`。令牌管理返回 403 时，请检查登录状态、项目归属和网页 CSRF 会话。MCP 请求返回 401 时，请检查令牌是否过期、已撤销或属于其他项目。
- 使用 Node.js 24 运行 `node --test tests/*.test.mjs`。集成测试使用 Python 3 和 `requests`，仅针对 `http://127.0.0.1:18088` 上的独立测试实例。设置测试账号的 `OVERLEAF_TEST_EMAIL` 和 `OVERLEAF_TEST_PASSWORD`，运行 `python3 tests/mcp_integration.py`。它会新建两个空白项目、测试有效期、跨项目隔离和全部工具并撤销测试令牌，测试项目保留在该实例。
