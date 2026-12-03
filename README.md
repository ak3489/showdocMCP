# ShowDoc MCP

把一条私有 ShowDoc 链接交给 AI（Qoder / Trae / Cursor 等），自动拿到接口文档的标题、正文 Markdown，并把正文里的图片下载到本地。

ShowDoc 页面需要登录，AI 直接访问链接拿不到内容。本工具通过 ShowDoc 的 `/api/page/info` 接口读取页面，认证按 `user_token → api_key/api_token → Cookie → 匿名` 顺序自动尝试。

## 获取凭证

### 推荐：user_token

1. 浏览器登录 ShowDoc。
2. 按 `F12` 打开开发者工具，切到 **Application（应用）** → **Local Storage** → 选 ShowDoc 域名。
3. 找到键 `userinfo`，展开值（通常是 JSON 字符串），复制其中的 `user_token`。
4. 填到 MCP 配置的 `SHOWDOC_USER_TOKEN`。

### 备选

- **项目级 api_key / api_token**：ShowDoc 项目设置 → 开放API。只能读取该项目，分别填 `SHOWDOC_API_KEY`、`SHOWDOC_API_TOKEN`。
- **Cookie**：F12 → Network → 任意请求的 `Cookie` 请求头，完整填到 `SHOWDOC_COOKIE`。会过期，适合临时用。

## 配置到 Qoder / Trae

**Qoder**：`Ctrl+Shift+,` 打开设置 → 扩展管理 → 连接器 → 添加，粘贴下面的 JSON → 保存。

**Trae**：设置 → `MCP` → `添加` → `手动添加`，粘贴同样的 JSON → 确认。也可以写进项目根目录的 `.trae/mcp.json`。

```json
{
  "mcpServers": {
    "showdoc": {
      "command": "node",
      "args": ["<仓库路径>/src/mcp-server.js"],
      "env": {
        "SHOWDOC_USER_TOKEN": "粘贴你的 user_token",
        "SHOWDOC_OUTPUT_DIR": "<仓库路径>/.showdoc-fetcher"
      }
    }
  }
}
```

把 `<仓库路径>` 换成你克隆本仓库的位置，`/src/mcp-server.js` 不要改。Windows 用正斜杠，如 `D:/code/showdoc-mcp`；macOS / Linux 用绝对路径，如 `/Users/you/code/showdoc-mcp`。

假设仓库克隆在 `D:/code/showdoc-mcp`，`args` 就写成：

```json
"args": ["D:/code/showdoc-mcp/src/mcp-server.js"]
```

上面的 `env` 已把输出目录放进仓库（默认是 `~/.showdoc-fetcher`），这一行就是：

```json
"SHOWDOC_OUTPUT_DIR": "<仓库路径>/.showdoc-fetcher"
```

同样把 `<仓库路径>` 换成你克隆本仓库的位置。Windows 用正斜杠，如 `D:/code/showdoc-mcp/.showdoc-fetcher`；macOS / Linux 用绝对路径，如 `/Users/you/code/showdoc-mcp/.showdoc-fetcher`。

假设仓库克隆在 `D:/code/showdoc-mcp`，`SHOWDOC_OUTPUT_DIR` 就写成：

```json
"SHOWDOC_OUTPUT_DIR": "D:/code/showdoc-mcp/.showdoc-fetcher"
```

该目录已加入 `.gitignore`，不会误提交。不加这一行则使用默认值 `~/.showdoc-fetcher`，Windows 下即 `C:\Users\用户名\.showdoc-fetcher`。

可选环境变量：

| 变量 | 说明 | 默认值 |
|---|---|---|
| `SHOWDOC_USER_TOKEN` | 个人令牌（推荐） | — |
| `SHOWDOC_API_KEY` / `SHOWDOC_API_TOKEN` | 项目级凭证 | — |
| `SHOWDOC_COOKIE` | 浏览器登录 Cookie，兜底 | — |
| `SHOWDOC_OUTPUT_DIR` | Markdown 与图片的输出根目录 | `~/.showdoc-fetcher`（Windows 如 `C:\Users\用户名\.showdoc-fetcher`） |

保存后展开 `showdoc` 服务，能看到 `showdoc_fetch_page` 即连接成功。

## 使用

```
接口文档：https://showdoc.example.com/web/#/123456/7890
按这个接口实现用户列表页
```

AI 会调用 `showdoc_fetch_page`，返回：

- 页面标题、项目 ID / 页面 ID、更新时间
- 正文（Markdown 页面原样保留；HTML 页面自动转 Markdown，表格、图片、代码块都处理）
- 图片下载到本地，Markdown 中以 `images/01.png` 相对路径引用

工具参数：

| 参数 | 必填 | 说明 |
|---|---|---|
| `url` | 是 | ShowDoc 页面完整链接，形如 `/web/#/<项目ID>/<页面ID>` |
| `download_images` | 否 | 是否下载图片，默认 `true` |

## 命令行验证

配置 MCP 前，建议先跑一次确认凭证有效：

```bash
cd <仓库路径>
SHOWDOC_USER_TOKEN=你的token node src/cli.js "https://showdoc.example.com/web/#/123456/7890"
```

```text
用法：showdoc-fetch <ShowDoc链接> [选项]

选项：
  --out <目录>        输出根目录，默认 ~/.showdoc-fetcher
  --no-images         不下载图片
  --json              只输出结果元信息 JSON
```

## 输出结构

```text
~/.showdoc-fetcher/
└── 7890/
    ├── page.md          # 完整 Markdown，图片用相对路径引用
    └── images/
        ├── 01.png
        └── 02.png
```

## 与 TAPD MCP 配合

需求在 TAPD、接口文档在 ShowDoc 时的典型流程：

1. `tapd_fetch_story` 拉取需求正文、评论和评论里的截图。
2. 评论里出现 ShowDoc 链接，调用 `showdoc_fetch_page` 读取接口定义。
3. AI 拿到需求 + 接口字段后再开始实现，不需要你手工复制接口文档。

两套 MCP 互不冲突，可以同时安装。

## 故障排查

| 现象 | 原因与处理 |
|---|---|
| `您没有访问权限`（10103） | 凭证无效或账号对项目无权限。确认 `user_token` 复制完整；不行就改用 `SHOWDOC_COOKIE` 验证一下 |
| `页面不存在`（10101） | 页面 ID 或项目 ID 不对，确认链接是 `/web/#/<项目ID>/<页面ID>` |
| 图片提示「未能下载（保留原链接）」 | 图片需要登录态时，配置 `SHOWDOC_COOKIE` 后重试 |
| MCP 服务连不上 | `command` 里的 `node` 不在客户端 PATH，改成 `node.exe` 绝对路径（`where node` 查询） |
| 三种凭证都失败 | 打开 F12 → Network，手动刷新一个文档页，找到 `page/info` 请求，对比实际携带的认证字段 |

## 项目结构

```text
src/
├── mcp-server.js    # MCP stdio 服务，暴露 showdoc_fetch_page
├── showdoc.js       # 链接解析、多认证、图片下载、Markdown 组装
├── html-to-md.js    # ShowDoc HTML 页面 → GFM Markdown
└── cli.js           # 命令行入口
test/
└── e2e-mock.mjs     # 本地 mock ShowDoc 的端到端测试
```

## 测试

```bash
node test/e2e-mock.mjs
```

覆盖链接解析、三种认证回退、Markdown/HTML 页面、图片下载（含 Cookie）、文件落盘，不需要真实凭证。

## 安全

- `user_token` / `api_token` / Cookie 只放在 MCP 配置的 `env` 或环境变量里，不要提交到仓库。
- 抓取到的接口文档可能包含内部信息，输出目录（`~/.showdoc-fetcher`）按需清理。
- 工具只做只读请求，不会修改 ShowDoc 内容。
