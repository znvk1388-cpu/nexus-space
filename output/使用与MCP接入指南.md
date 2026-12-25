# 星枢 · Nexus Space 使用与 MCP 接入指南

- **一键启动**：双击 `一键启动.bat`，或运行 `npm start`
- **默认地址**：`http://127.0.0.1:3721`
- **本机目录配置**：编辑 `data/config.local.json`（已被 `.gitignore` 忽略，不随仓库上传）

## 五大核心视图

1. **指挥台**：实时时钟、技术与开源热榜、月度权益回本打卡、全盘自动发现项目台账（支持来源与技术栈筛选、一键预览 README）、AI 工具书签与快捷指令板。
2. **知识星系**：`天文台轨道` / `3D 引力物理` 双布局切换，`Shift+拖拽` 固定星体，悬停高亮 `1-hop` 邻域，支持来源过滤与防重叠中文标签。
3. **光追实验室**：纯 WebGL2 渐进式蒙特卡洛路径追踪（玻璃折射、Beer-Lambert 吸收、金属微表面、投影焦散光斑、主光方位角与环境光调节、薄透镜景深、ACES 色调映射与目标采样自动收敛），内置 5 套场景预设并支持导出无损 PNG。
4. **知识库**：SQLite WAL + Markdown 实时分栏预览 + `[[双向链接]]` 与反向链接，保存同步镜像至 `data/notes/`。
5. **MCP 接入**：从界面一键复制 `mcpServers` 配置片段挂载 `nexus-space`。

## MCP 配置示例

```json
{
  "mcpServers": {
    "nexus-space": {
      "command": "node",
      "args": [
        "--no-warnings",
        "<你的项目路径>/mcp-server.mjs"
      ]
    }
  }
}
```
