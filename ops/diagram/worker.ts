import { initialize, render } from 'mermaid'

type Request = { source: string; dark: boolean }
type Drawing = { svg: string } | { line: number }

initialize({
  startOnLoad: false,
  securityLevel: 'stricter',
  deterministic: true,
  linkSchemes: [],
  output: { cssVariables: false, dataAst: false },
  limits: { maxSourceLength: 50_000, maxEdges: 600, maxNodes: 600, maxDepth: 30, maxOutputLength: 4_000_000, maxLayoutWork: 500_000 },
})

// Do not install DOM bindings, click handlers, external icons, or fonts.
// This same pure drawing function runs in a Worker and in the offline HTML.
export async function draw({ source, dark }: Request): Promise<Drawing> {
  try {
    const result = await render('diagram', source, {
      config: { theme: dark ? 'dark' : 'default' },
    })
    return { svg: result.svg }
  } catch (error) {
    const line = error instanceof Error && 'line' in error ? error.line : undefined
    return { line: typeof line === 'number' && Number.isSafeInteger(line) && line > 0 ? line : 0 }
  }
}

if (typeof document === 'undefined' && typeof self !== 'undefined') {
  self.onmessage = async ({ data }: MessageEvent<Request>) => self.postMessage(await draw(data))
}
