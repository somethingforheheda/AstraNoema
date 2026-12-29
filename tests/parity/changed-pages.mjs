// Match the specific in-flight mutation in a browser test. Text entries below
// are inserted fragments only. Persistence is checked by reading sync separately.
import * as Y from 'yjs'

export function changedPages(body) {
  const pages = body?.delta?.pages
  if (!body?.yjs) return pages
  const result = { ...pages }
  for (const [id, patch] of Object.entries(body.yjs)) {
    const page = result[id] = { blocks: [] }
    if (patch.fields) {
      const doc = new Y.Doc()
      try {
        const changes = doc.getMap('fields')
        Y.applyUpdate(doc, Buffer.from(patch.fields.update, 'base64'))
        for (const [key, value] of changes) {
          if (key.startsWith('p:') && value) page[key.slice(2)] = JSON.parse(value)
          if (key.startsWith('b:')) page.blocks.push(JSON.parse(value))
        }
      } finally { doc.destroy() }
    }
    for (const [key, edit] of Object.entries(patch.text)) {
      if (key === 'title') page.title = edit.insert
      else page.blocks.push({ id: key.slice(2), html: edit.insert })
    }
  }
  return result
}
