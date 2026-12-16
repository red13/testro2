import { describe, it, expect, afterEach } from 'vitest'
import net from 'node:net'
import { SimManager, type Received } from './manager'
import type { LinkStateChange } from './link'
import { createConnection, createDeviceNode, type DeviceNode } from '../../src/shared/model'

// 実際に 127.0.0.1 で TCP の待ち受け・接続を行うテスト

const device = (name: string, port = 0): DeviceNode =>
  createDeviceNode({ name, x: 0, y: 0, color: 'primary', device: { port } })

/** 条件が満たされるまで待つ（TCP の受信は非同期のため） */
const waitFor = async (check: () => boolean, timeoutMs = 3000) => {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('待ち時間を超えました')
    await new Promise(r => setTimeout(r, 10))
  }
}

/** そのポートで待ち受けられる（＝解放されている）か */
const canListen = (port: number) =>
  new Promise<boolean>(resolve => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
  })

/** 指定ポートへ外部クライアントとしてデータを送る */
const sendExternal = (port: number, data: Buffer) =>
  new Promise<void>((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.end(data, () => resolve()))
    socket.on('error', reject)
  })

describe('SimManager', () => {
  const managers: SimManager[] = []
  const newManager = () => {
    const m = new SimManager()
    managers.push(m)
    return m
  }

  afterEach(async () => {
    await Promise.all(managers.splice(0).map(m => m.stop()))
  })

  it('各デバイスに別々のポートが自動で割り当てられ、コネクションが open になる', async () => {
    const d1 = device('Device1')
    const d2 = device('Device2')
    const c1 = createConnection(d1.id, d2.id, 'tcp')
    const m = newManager()
    const states: LinkStateChange[] = []
    m.on('linkState', e => states.push(e))

    const ports = await m.start([d1, d2], [c1])

    expect(ports[d1.id]).toBeGreaterThan(0)
    expect(ports[d2.id]).toBeGreaterThan(0)
    expect(ports[d1.id]).not.toBe(ports[d2.id])
    expect(states.map(s => s.state)).toEqual(['connecting', 'open'])
  })

  it('送ったバイト列がそのまま届き、送信元とコネクションが特定される', async () => {
    const d1 = device('Device1')
    const d2 = device('Device2')
    const c1 = createConnection(d1.id, d2.id, 'tcp')
    const m = newManager()
    const received: Received[] = []
    m.on('received', e => received.push(e))
    await m.start([d1, d2], [c1])

    const payload = Buffer.from([0x01, 0x02, 0xff, 0x00, 0x41])
    await m.send(c1.id, payload)
    await waitFor(() => received.length > 0)

    expect(received[0].from).toBe(d1.id)
    expect(received[0].to).toBe(d2.id)
    expect(received[0].connectionId).toBe(c1.id)
    expect([...received[0].bytes]).toEqual([...payload])
  })

  it('大きなデータ（1MB）も欠けずに届く', async () => {
    const d1 = device('Device1')
    const d2 = device('Device2')
    const c1 = createConnection(d1.id, d2.id, 'tcp')
    const m = newManager()
    const chunks: Buffer[] = []
    m.on('received', e => chunks.push(e.bytes))
    await m.start([d1, d2], [c1])

    const big = Buffer.from(Uint8Array.from({ length: 1024 * 1024 }, (_, i) => i % 251))
    await m.send(c1.id, big)
    await waitFor(() => chunks.reduce((n, c) => n + c.length, 0) >= big.length)

    expect(Buffer.concat(chunks).equals(big)).toBe(true)
  })

  it('シミュレーション外からの接続は、送信元なし（from = null）として扱う', async () => {
    const d1 = device('Device1')
    const m = newManager()
    const received: Received[] = []
    m.on('received', e => received.push(e))
    const ports = await m.start([d1], [])

    await sendExternal(ports[d1.id], Buffer.from('ext'))
    await waitFor(() => received.length > 0)

    expect(received[0].from).toBeNull()
    expect(received[0].connectionId).toBeNull()
    expect(received[0].bytes.toString()).toBe('ext')
  })

  it('存在しないノードを指すコネクションは error になり、他は影響を受けない', async () => {
    const d1 = device('Device1')
    const d2 = device('Device2')
    const ok = createConnection(d1.id, d2.id, 'tcp')
    const bad = createConnection(d1.id, 'no-such-node', 'tcp')
    const m = newManager()
    const states: LinkStateChange[] = []
    m.on('linkState', e => states.push(e))

    await m.start([d1, d2], [ok, bad])

    expect(m.getLink(ok.id)?.state).toBe('open')
    expect(states.find(s => s.connectionId === bad.id)?.state).toBe('error')
  })

  it('コネクションを削除すると closed になり、以後の送信はエラー', async () => {
    const d1 = device('Device1')
    const d2 = device('Device2')
    const c1 = createConnection(d1.id, d2.id, 'tcp')
    const m = newManager()
    const states: string[] = []
    m.on('linkState', e => states.push(e.state))
    await m.start([d1, d2], [c1])

    await m.removeConnection(c1.id)

    expect(states[states.length - 1]).toBe('closed')
    await expect(m.send(c1.id, Buffer.from('x'))).rejects.toThrow(/見つかりません/)
  })

  it('受信側デバイスが止まると error になり、以後の送信はエラー（自動再接続しない）', async () => {
    const d1 = device('Device1')
    const d2 = device('Device2')
    const c1 = createConnection(d1.id, d2.id, 'tcp')
    const m = newManager()
    await m.start([d1, d2], [c1])

    await m.getDevice(d2.id)!.stop()
    await waitFor(() => m.getLink(c1.id)?.state === 'error')

    await expect(m.send(c1.id, Buffer.from('x'))).rejects.toThrow(/開いていません/)
  })

  it('停止すると、正常なコネクションは error ではなく closed になり、ポートが解放される', async () => {
    const d1 = device('Device1')
    const d2 = device('Device2')
    const c1 = createConnection(d1.id, d2.id, 'tcp')
    const m = newManager()
    const states: string[] = []
    m.on('linkState', e => states.push(e.state))
    const ports = await m.start([d1, d2], [c1])

    await m.stop()

    expect(states).toEqual(['connecting', 'open', 'closed'])
    expect(m.running).toBe(false)
    for (const port of Object.values(ports)) {
      expect(await canListen(port)).toBe(true)
    }
  })

  it('使用中のポートを指定すると、起動済みのデバイスを止めてエラーにする', async () => {
    const blocker = net.createServer()
    await new Promise<void>(r => blocker.listen(0, '127.0.0.1', () => r()))
    const busy = (blocker.address() as net.AddressInfo).port
    const m = newManager()

    try {
      await expect(m.start([device('Device1'), device('Busy', busy)], [])).rejects.toThrow(/EADDRINUSE/)
      expect(m.running).toBe(false)
    } finally {
      await new Promise(r => blocker.close(r))
    }
  })
})
