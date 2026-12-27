import { codexSetupSteps } from './codex-prompt'

interface Setup {
  label: string
  hint: string
  steps: string
}

// Clients differ in where a user installs a server and completes consent.
// No client can select the account or grant on behalf of the user.
export const clients = {
  auto: {
    label: '通用 · 自动识别',
    hint: '把提示词发给你正在用的 AI。它会先确认当前客户端的接入方式。',
    steps: '识别当前客户端、版本和使用入口。无法判断时只问我正在用哪个客户端。优先用该客户端自己的用户级 MCP 设置或远程连接器。不要配置其他应用。',
  },
  desktop: {
    label: 'Codex 桌面端',
    hint: '粘贴到电脑上的 Codex 对话中。',
    steps: codexSetupSteps('desktop'),
  },
  cli: {
    label: 'Codex 命令行',
    hint: '粘贴到日常使用的 Codex CLI 对话中。',
    steps: codexSetupSteps('cli'),
  },
  claude: {
    label: 'Claude 连接器',
    hint: '粘贴到 Claude 对话中。添加自定义连接器时选择自动注册。',
    steps: '使用 Claude 设置中的连接器添加自定义远程连接器，选择 OAuth 和自动注册（DCR）。确认 Claude 云端可以访问目标站点。如果由组织管理，说明缺少的权限。不要改 Claude Code 或本地启动配置。',
  },
  claudeCode: {
    label: 'Claude Code',
    hint: '粘贴到 Claude Code 会话中，使用个人配置。',
    steps: '使用 Claude Code 的 HTTP 类型和 user 范围管理个人 MCP，使用 /mcp 查看并完成认证。不要编辑项目里的共享配置或其他 Claude 客户端。',
  },
  cursor: {
    label: 'Cursor',
    hint: '粘贴到 Cursor 的 AI 对话中。',
    steps: '先核对当前版本的用户级 MCP 设置。使用 mcp.json 的版本在用户目录的 .cursor/mcp.json 中合并 mcpServers.boundless.url，保留其他服务。不要改项目文件。',
  },
  vscode: {
    label: 'VS Code',
    hint: '粘贴到 VS Code 的聊天窗口，使用当前用户配置。',
    steps: '使用 VS Code 当前用户配置中的 MCP: Add Server 或 MCP: Open User Configuration，选择 HTTP，服务项 servers.boundless 的 type 为 http。不要改仓库的 .vscode 或其他编辑器的配置。',
  },
} satisfies Record<string, Setup>

export type McpClient = keyof typeof clients

export function serviceOrigin(endpoint: string) {
  const url = new URL(endpoint)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username || url.password || endpoint !== url.origin + '/mcp'
  ) throw new Error('请检查 MCP 服务地址')
  return url.origin
}

export function setupPrompt(target: McpClient, endpoint: string) {
  const origin = serviceOrigin(endpoint)
  const client = clients[target]
  return [
    '请帮我把无界笔记接入' + (target === 'auto' ? '当前 AI 客户端' : client.label) + '，在同一个入口验证连接。',
    '连接名为 boundless。站点为 ' + origin + ' ，在站点根地址后拼接 /mcp 作为服务地址。',
    '使用远程 MCP（Streamable HTTP）和 OAuth，支持发现、动态客户端注册（DCR，公开客户端）和 PKCE S256。仅支持 stdio、需要固定密钥或不兼容时请说明原因并停止。',
    '先检查本客户端的已有配置，同一地址复用已有连接（含旧名 boundless-remote）。同名指向别处时先问我，不覆盖其他服务。',
    client.steps,
    '如果不能代为操作，只给我该客户端的设置步骤。不要假装完成。需要确认权限时由我本人选择。不要新建个人令牌，不要索取、复制或展示密码、令牌、授权链接。',
    '在目标客户端检查工具列表并只读调用 workspace_info。已可用就结束。仅在明确未登录或授权失效时发起一次 OAuth，已有登录流程就等待完成。网络、权限或兼容性错误请说明原因，不要反复登录。',
    '授权后在同一客户端复查工具列表与 workspace_info，报告实际可用功能。不要读取笔记正文、修改笔记或通过写入测试权限。',
  ].join('\n\n')
}
