import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const port = Number(process.env.PORT || 8793)

const server = http.createServer(async (req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0])
  const rel = urlPath === '/' ? '/index.html' : urlPath
  const filePath = join(root, rel)
  try {
    const data = await readFile(filePath)
    const type = filePath.endsWith('.html')
      ? 'text/html; charset=utf-8'
      : filePath.endsWith('.json')
        ? 'application/json'
        : 'application/octet-stream'
    res.writeHead(200, { 'Content-Type': type })
    res.end(data)
  } catch {
    res.writeHead(404)
    res.end('not found')
  }
})

server.listen(port, '127.0.0.1', () => {
  console.log(`http://127.0.0.1:${port}/`)
})
