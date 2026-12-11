import type { Server } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import type { BedManager } from '../beds/manager.js'

/**
 * The app's live socket: `GET /beds/stream?token=<session>` upgraded to
 * WebSocket. One-way, server to app. React Native has first-class WebSocket
 * support and no reliable streaming fetch, which is why this is not SSE.
 */
export function attachLiveSocket(server: Server, manager: BedManager) {
  const wss = new WebSocketServer({ noServer: true })

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (url.pathname !== '/beds/stream') {
      socket.destroy()
      return
    }
    const found = manager.session(url.searchParams.get('token'))
    if (!found) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
      socket.destroy()
      return
    }
    wss.handleUpgrade(request, socket, head, (ws) => serve(ws, found.account))
  })

  const serve = (ws: WebSocket, account: string) => {
    let alive = true
    const detach = manager.attach(account, (event) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event))
    })
    // Mobile networks drop idle sockets silently. Ping, and cut loose anything that stops answering.
    const heartbeat = setInterval(() => {
      if (!alive) {
        ws.terminate()
        return
      }
      alive = false
      ws.ping()
    }, 25_000)
    ws.on('pong', () => {
      alive = true
    })
    ws.on('close', () => {
      clearInterval(heartbeat)
      detach()
    })
    ws.on('error', () => ws.terminate())
  }

  return wss
}
