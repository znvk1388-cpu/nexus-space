# 星枢 · Nexus Space

零外部 npm 依赖的 **3D 空间个人指挥台 + 本地双链知识库 + WebGL2 实时路径追踪实验室 + 专属 MCP Server**。

- **在线演示网站**：https://znvk1388-cpu.github.io/nexus-space/

既可在 **本机作为桌面应用/本地全栈服务运行**（自动扫描并实时监听你所有的开发项目目录），也可直接访问 **GitHub Pages 在线演示网站**（无后端时自动切换演示模式，保留全部 3D 星系、实时光追与双链知识库体验）。

## 核心特性（融合多个优秀开源作品灵感）

- **全盘项目自动发现与家族分组（指挥台）**：配置 `data/config.local.json` 后自动扫描多根目录（支持分类目录、扁平目录与中英别名合并 `familyAliases`），自动将多版本同名项目折叠为系列并标记最新版；通过 `fs.watch` + 定时增量扫描实时收录新项目。
- **Obsidian 主库与 Notion 单向看板联动**：只读索引 Obsidian Vault（跳过 `02-原始资料/raw/` 保护原文，图谱中融合 `[[双链]]` 并支持 `obsidian://` 一键跳转）；速记与 `Ctrl+Alt+K` 浮窗严格遵循 `AGENTS.md` 写入 `01-收集箱/` 并自动追加维护日志；一键导出 Notion 重点项目系列总表与知识周报。
- **专属 MCP Server（11 个工具）**：零依赖 stdio JSON-RPC 2.0 服务 `mcp-server.mjs`，内置项目家族归并、Obsidian 只读检索、收集箱写入记日志等 11 个工具与 2 个资源，让 Antigravity / Codex / Claude / Cursor 共用同一套本地大脑。
- **仪表盘与多主题体验**（借鉴 `glanceapp/glance`、`lissy93/dashy`）：实时时钟、技术热榜（支持离线兜底）、3 套精选主题（`深海天文台` / `极地银灰` / `森林苔岩`）、月度权益回本打卡、AI 工具书签与 `Ctrl+K` 全局命令面板。
- **3D 知识星系**（借鉴 `vasturiano/3d-force-graph`、Obsidian Graph View）：支持 **`天文台轨道`** 与 **`3D 引力物理`**（Coulomb 排斥 + Hooke 弹簧）双模式切换、`Shift+拖拽` 固定星体位置、来源过滤、悬停 `1-hop` 邻域高亮、防重叠中文标签与双击聚焦。
- **WebGL2 实时光追实验室**（借鉴 `erichlof/THREE.js-PathTracing-Renderer`）：纯 GLSL 渐进式蒙特卡洛路径追踪（`RGBA32F` HDR 累加，兼容 `RGBA16F`/`RGBA8` 自动回退），内置 **4 套程序化 HDRI 环境贴图**（深海天文台 / 黄金工作室 / 极地冰原 / 暗室双灯）、**玻璃投影焦散光斑**、薄透镜景深 DoF、ACES 色调映射、目标采样自动收敛（`32 / 64 / 128 / 256 / 无限 SPP`）、**6 套预设场景（含实时 `8×8×8` 光追体素建造沙盒，支持 Alt 放/Shift 拆与 6 种物理材质！）** 与无损 PNG 大片导出。
- **Windows 全局快捷键悬浮搜索窗**（`quick-launcher.pyw` / `启动全局搜索浮窗.bat`）：零 pip 依赖（Python 内置 `tkinter` + Win32 `RegisterHotKey`），任意窗口按 **`Ctrl+Alt+K`** 呼出速搜全盘项目、打开文件夹，或输入 `+ 内容` 直接速记写入 SQLite 知识库。
- **本地知识库**：基于 Node 24 原生 `node:sqlite`（WAL 模式），支持 Markdown 实时分栏预览、`[[双向链接]]` 自动解析与反向链接，保存时同步镜像到 `data/notes/`。
- **专属 MCP Server**：零依赖 stdio JSON-RPC 2.0 服务 `mcp-server.mjs`，内置 8 个工具与 2 个资源，直接让 Antigravity / Claude / Cursor 检索并读写星枢。

## 两种使用方式

### 1. 本机完整版（推荐日常使用）

要求：Node.js >= 22.5（推荐 Node 24）。无需 `npm install`。

```bash
git clone https://github.com/znvk1388-cpu/nexus-space.git
cd nexus-space
npm start
# 或在 Windows 双击 一键启动.bat（自动以 Edge/Chrome 独立应用窗口打开）
```

在 `data/config.local.json` 中填写你想自动扫描的本地项目目录（`data/` 已加入 `.gitignore`，绝不会被上传到 GitHub）：

```json
{
  "scanRoots": [
    { "path": "D:\\MyProjects", "origin": "Antigravity", "mode": "categorized" },
    { "path": "D:\\OtherWorkspace", "origin": "Codex", "mode": "mixed" }
  ],
  "allowedOpenRoots": ["D:\\MyProjects", "D:\\OtherWorkspace"]
}
```

### 2. 纯静态在线网站版（GitHub Pages）

本仓库通过 `gh-pages` 分支发布 `public/` 目录到 https://znvk1388-cpu.github.io/nexus-space/。无后端 API 时会自动切换至无隐私的 `demo-data.js` 演示模式，笔记与打卡保存在访客自己的浏览器 `localStorage`。

更新静态演示站只需执行：

```bash
git subtree push --prefix=public origin gh-pages
```

## MCP Server 接入配置

```json
{
  "mcpServers": {
    "nexus-space": {
      "command": "node",
      "args": [
        "--no-warnings",
        "/path/to/nexus-space/mcp-server.mjs"
      ]
    }
  }
}
```

## 自动化测试

```bash
npm test
```

## 开源协议

MIT License
