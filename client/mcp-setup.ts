// Only the trusted site origin varies. The prompt never contains the current
// note, a share path, account data or an OAuth callback.
function serviceOrigin(endpoint: string) {
  const url = new URL(endpoint)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username || url.password || endpoint !== url.origin + '/mcp'
  ) throw new Error('请检查 MCP 服务地址')
  return url.origin
}

export function setupPrompt(endpoint: string) {
  const origin = serviceOrigin(endpoint)
  return [
    '请把星念笔记（AstraNoema）接入我正在使用的 AI 客户端。先识别当前应用与运行环境，优先使用它自己的用户级 MCP 设置。无法确定时再问我。',
    '服务名为 boundless，站点为 ' + origin + ' ，请在站点根地址后拼接 /mcp。使用 Streamable HTTP 和 OAuth 自动注册（DCR，公开客户端，PKCE S256）。',
    '先检查现有连接。同一地址复用已有配置和授权，旧名 boundless-remote 也可复用。同名指向别处时先问我。保留其他配置，不在项目仓库保存凭据。',
    '始终在同一客户端和凭据存储中完成配置、登录和验证。只有明确缺少有效授权时才发起一次 OAuth，让我在浏览器确认账号和权限。已有登录流程就等它完成，网络或权限错误不要重复登录。',
    '完成后检查工具列表，只读调用 workspace_info，报告实际结果。不要读取笔记正文、写入笔记、创建个人令牌或索取密码、令牌、授权链接。',
    '如果无法直接操作，告诉我当前客户端的设置步骤。如果不支持所需协议，说明具体缺少什么。',
  ].join('\n\n')
}
