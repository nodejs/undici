import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'

const server = createServer((req, res) => {
  res.end('Hello there!')
})

const wss = new WebSocketServer({
  server,
  perMessageDeflate: false,
  maxPayload: 1024 * 1024 * 1024
})

wss.on('connection', (ws) => {
  ws.on('error', console.error)
  ws.on('message', (message, isBinary) => {
    ws.send(message, { binary: isBinary })
  })
})

server.listen(8080, () => {
  console.log('Listening to port 8080')
})
