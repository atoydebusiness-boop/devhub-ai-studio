import { EventEmitter, once } from 'node:events'
import { createServer, type Socket } from 'node:net'

import { expect, it, onTestFinished, vi } from 'vitest'
import type * as Ws from 'ws'
import { WebSocket } from 'ws'

import { defaultRelayLimits, relaySubprotocol } from '@cherrystudio/relay-protocol'

import { maintainRelayConnection } from '../relayConnection'

const createSocket = vi.hoisted(() => vi.fn())
vi.mock('ws', async (importOriginal) => {
  const ws = await importOriginal<typeof Ws>()
  return {
    ...ws,
    default: Object.assign(
      function (...args: unknown[]) {
        return createSocket(...args)
      },
      { OPEN: ws.WebSocket.OPEN }
    )
  }
})

const origin = 'https://relay.example.com'
const sessionId = 'pending'
const log = Object.assign(() => {}, { enabled: false, trace() {}, error() {}, newScope: () => log })

class Listener extends EventEmitter {
  bufferedAmount = 0
  protocol = relaySubprotocol
  readyState: number = WebSocket.OPEN
  send = vi.fn()
  terminate() {
    this.readyState = WebSocket.CLOSED
  }
  deliver(message: object) {
    this.emit('message', JSON.stringify({ v: 1, ...message }), false)
  }
}

async function start() {
  const peers: Socket[] = []
  const server = createServer((peer) => {
    peers.push(peer)
    peer.resume()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing TCP address')

  const listener = new Listener()
  const sockets: WebSocket[] = []
  createSocket
    .mockReset()
    .mockReturnValueOnce(listener)
    .mockImplementation((_url, protocols, options) => {
      const socket = new WebSocket(`ws://127.0.0.1:${address.port}`, protocols, options)
      sockets.push(socket)
      return socket
    })
  const controller = new AbortController()
  const onStatus = vi.fn()
  const onStream = vi.fn()
  const done = maintainRelayConnection({
    origin,
    hostKey: 'a'.repeat(64),
    signal: controller.signal,
    log,
    onStatus,
    onStream
  })
  onTestFinished(async () => {
    controller.abort()
    for (const peer of peers) peer.destroy()
    await server[Symbol.asyncDispose]()
    await done
  })
  await vi.waitFor(() => expect(createSocket).toHaveBeenCalled())
  listener.emit('open')
  listener.deliver({ type: 'listening', targetId: onStatus.mock.calls[0][1].targetId, ownerEpoch: 'epoch' })
  listener.deliver({
    type: 'offer',
    sessionId,
    ownerEpoch: 'epoch',
    limits: defaultRelayLimits,
    ticket: 'b'.repeat(64),
    expiresInMs: 10_000
  })
  await vi.waitFor(() => expect(peers).toHaveLength(1))
  const socket = sockets[0]
  expect(socket.readyState).toBe(WebSocket.CONNECTING)
  return { listener, socket, peers, controller, done, onStatus, onStream }
}

it('closes a connecting data socket on session_closed and keeps listening', async () => {
  const { listener, socket } = await start()
  listener.deliver({ type: 'session_closed', sessionId, reason: 'CANCELLED' })
  await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED))
  const nonce = 'a'.repeat(32)
  listener.deliver({ type: 'probe', nonce })
  expect(listener.send).toHaveBeenLastCalledWith(JSON.stringify({ v: 1, type: 'probe_ack', nonce }))
})

it('closes a connecting data socket and retries after the listener disconnects', async () => {
  const { listener, socket, onStatus } = await start()
  const retry = new Listener()
  createSocket.mockReturnValueOnce(retry)
  listener.emit('close', 1012)
  await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED))
  expect(onStatus).toHaveBeenLastCalledWith('unavailable', expect.anything())
  await vi.waitFor(() => expect(createSocket).toHaveBeenCalledTimes(3), { timeout: 2500 })
  retry.emit('open')
  retry.deliver({ type: 'listening', targetId: onStatus.mock.calls[0][1].targetId, ownerEpoch: 'next' })
  expect(onStatus).toHaveBeenLastCalledWith('connected', expect.anything())
})

it('stops the listener and connecting data socket on external abort', async () => {
  const { listener, socket, controller, done } = await start()
  controller.abort()
  await done
  await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED))
  expect(listener.readyState).toBe(WebSocket.CLOSED)
})
