import { TextIndex } from './search-core'
let index = new TextIndex()

self.onmessage = ({data}) => {
  if (data.clear) index = new TextIndex()
  if (data.rows) index.set(data.rows)
  if (data.query) self.postMessage({ id: data.id, rows: index.search(data.query, data.ranked === true) })
}
