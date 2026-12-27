export type CodexTarget = 'desktop' | 'cli'

// Keep the desktop and command-line login stores independent. Older desktop
// builds may use the CLI store, newer builds may use the app's own storage.
export function codexSetupSteps(target: CodexTarget) {
  const desktop = target === 'desktop'
  const store = desktop
    ? '优先用桌面应用自己的 MCP 登录入口。若需借助终端，优先用应用自带的 Codex，先确认版本和凭据存储。仅在该版本确认支持并使用 secrets 时，检查、登录和验证都要为本次进程指定 --enable secret_auth_storage。不要先用默认 CLI 登录，也不要永久修改全局存储设置。若无法确定存储方式，请引导我从桌面应用登录。'
    : '使用我日常终端中的 Codex CLI、当前 CODEX_HOME 和原有凭据存储。检查、登录和验证都用同一环境。无需给桌面应用另做授权。'

  return [
    store,
    '缺少连接时，在当前用户的 config.toml 中添加 [mcp_servers.boundless] 和 url，保留其他设置。不要同时执行会自动触发登录的添加命令。',
  ].join('\n')
}
