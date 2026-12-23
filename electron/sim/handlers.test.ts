import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createSimHandlers, decideMode, type SimHandlers } from './handlers'
import { toHex } from '../../src/shared/payload'
import { createConnection, createDeviceNode, type SimConfig, type SimEvent } from '../../src/shared/model'
import { parseInterfaces } from '../../src/shared/interfaces'

// IPC から呼ばれる処理と、通信ログファイルの出力（実際に TCP で通信する）

const waitFor = async (check: () => boolean, timeoutMs = 3000) => {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('待ち時間を超えました')
    await new Promise(r => setTimeout(r, 10))
  }
}

const readLines = (file: string) =>
  fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))

/** 2台構成（TCP）。preload と同じく JSON 経由のプレーンなオブジェクトにして渡す */
const twoDevices = () => {
  const d1 = createDeviceNode({ name: 'Device1', x: 0, y: 0 })
  const d2 = createDeviceNode({ name: 'Device2', x: 0, y: 0, device: { kind: 'ECU' } })
  const c1 = createConnection(d1.id, d2.id, 'tcp')
  const config: SimConfig = JSON.parse(JSON.stringify({ nodes: [d1, d2], connections: [c1] }))
  return { config, c1 }
}

describe('createSimHandlers', () => {
  let dir: string
  let logEnabled: boolean
  let events: SimEvent[]
  let sim: SimHandlers

  beforeEach(() => {
    dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-logs-')), 'sub')
    logEnabled = true
    events = []
    // renderer へは IPC（structured clone）で送られるので、同じ変換を通して受け取る
    sim = createSimHandlers(e => events.push(structuredClone(e)), { logDir: () => (logEnabled ? dir : null) })
  })

  afterEach(async () => {
    await sim.stop()
  })

  it('開始 → テキスト送信 → HEX 送信 → 停止 で、イベントが順に通知される', async () => {
    const { config, c1 } = twoDevices()
    await sim.start(config)
    await sim.send(c1.id, { text: 'hello' })
    await sim.send(c1.id, { hex: '01 02 FF' })
    await waitFor(() => events.filter(e => e.type === 'received').reduce((n, e) => n + (e as { bytes: Uint8Array }).bytes.length, 0) >= 8)
    await sim.stop()

    const sent = events.filter(e => e.type === 'sent')
    expect(sent.map(e => toHex((e as { bytes: Uint8Array }).bytes))).toEqual(['68 65 6C 6C 6F', '01 02 FF'])
    const received = events.filter(e => e.type === 'received').flatMap(e => [...(e as { bytes: Uint8Array }).bytes])
    expect(toHex(new Uint8Array(received))).toBe('68 65 6C 6C 6F 01 02 FF')
    expect(events.filter(e => e.type === 'linkState').map(e => (e as { state: string }).state)).toEqual(['connecting', 'open', 'closed'])
  })

  it('不正な構成・不正な HEX・存在しないコネクションはエラーで返す', async () => {
    await expect(sim.start({} as SimConfig)).rejects.toThrow(/構成が不正/)
    const { config, c1 } = twoDevices()
    await sim.start(config)
    await expect(sim.send(c1.id, { hex: 'zz' })).rejects.toThrow(/0-9/)
    await expect(sim.send('nope', { text: 'x' })).rejects.toThrow(/見つかりません/)
  })

  describe('通信ログファイル', () => {
    it('Start〜Stop で1ファイル作られ、構成・ポート・送受信・停止の順に記録される', async () => {
      const { config, c1 } = twoDevices()
      const { logFile } = await sim.start(config)
      expect(logFile).not.toBeNull()
      expect(path.basename(logFile!)).toMatch(/^\d{8}-\d{6}(-\d+)?\.jsonl$/)

      await sim.send(c1.id, { text: 'Hello' })
      await waitFor(() => events.some(e => e.type === 'received'))
      await sim.stop()

      const lines = readLines(logFile!)
      expect(lines.map(l => l.type)).toEqual(['start', 'linkState', 'linkState', 'listening', 'sent', 'received', 'linkState', 'stop'])
      expect(lines[0].connections[0]).toEqual({ id: c1.id, from: 'Device1', to: 'Device2' })
      expect(lines[3].ports.Device1).toBeGreaterThan(0)
      expect(lines[4]).toMatchObject({ from: 'Device1', to: 'Device2', size: 5, hex: '48 65 6C 6C 6F' })
      expect(lines[5].hex).toBe(lines[4].hex)
      expect(lines[0].at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d$/)
    })

    it('停止する前でも、それまでの行はファイルに書かれている（途中で落ちても残る）', async () => {
      const { config, c1 } = twoDevices()
      const { logFile } = await sim.start(config)
      await sim.send(c1.id, { text: 'x' })
      await waitFor(() => events.some(e => e.type === 'received'))

      expect(readLines(logFile!).some(l => l.type === 'received')).toBe(true)
    })

    it('同じ秒に開始し直しても、別のファイルになる', async () => {
      const { config } = twoDevices()
      const a = await sim.start(config)
      await sim.stop()
      const b = await sim.start(config)
      await sim.stop()

      expect(a.logFile).not.toBe(b.logFile)
    })

    it('出力しない設定ではファイルを作らない', async () => {
      logEnabled = false
      const { config } = twoDevices()
      const { logFile } = await sim.start(config)
      await sim.stop()

      expect(logFile).toBeNull()
      expect(fs.existsSync(dir)).toBe(false)
    })

    it('開始に失敗した場合も、エラーを記録して閉じる', async () => {
      const blocker = net.createServer()
      await new Promise<void>(r => blocker.listen(0, '127.0.0.1', () => r()))
      const { config } = twoDevices()
      config.nodes[1].device.port = (blocker.address() as net.AddressInfo).port

      try {
        await expect(sim.start(config)).rejects.toThrow(/EADDRINUSE/)
      } finally {
        await new Promise(r => blocker.close(r))
      }

      const files = fs.readdirSync(dir)
      expect(files).toHaveLength(1)
      const lines = readLines(path.join(dir, files[0]))
      expect(lines.map(l => l.type)).toEqual(['start', 'error', 'stop'])
      expect(lines[1].message).toMatch(/開始できませんでした/)
    })
  })
})

describe('内部キュー方式（仮想時間）', () => {
  let dir: string
  let events: SimEvent[]
  let sim: SimHandlers

  /** 2台構成（内部キュー） */
  const queueDevices = () => {
    const d1 = createDeviceNode({ name: 'Device1', x: 0, y: 0 })
    const d2 = createDeviceNode({ name: 'Device2', x: 0, y: 0 })
    const c1 = createConnection(d1.id, d2.id)
    const config: SimConfig = JSON.parse(JSON.stringify({ nodes: [d1, d2], connections: [c1] }))
    return { config, c1 }
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-vlogs-'))
    events = []
    sim = createSimHandlers(e => events.push(structuredClone(e)), { logDir: () => dir })
  })

  afterEach(async () => {
    await sim.stop()
  })

  it('新しいコネクションは内部キュー方式になる', () => {
    expect(queueDevices().c1.transport).toBe('queue')
  })

  it('実行のしかたはコネクションの方式で決まり、混在はエラー', () => {
    const { config } = queueDevices()
    expect(decideMode(config)).toBe('virtual')
    expect(decideMode({ nodes: config.nodes, connections: [] })).toBe('virtual')
    expect(decideMode({ nodes: config.nodes, connections: config.connections.map(c => ({ ...c, transport: 'tcp' as const })) })).toBe('tcp')
    const mixed = { nodes: config.nodes, connections: [config.connections[0], { ...config.connections[0], id: 'c2', from: config.connections[0].to, to: config.connections[0].from, transport: 'tcp' as const }] }
    expect(() => decideMode(mixed)).toThrow(/同時に使えません/)
  })

  it('ポートを開かずに開始し、コネクションはすぐ open になる。送ったデータは同じ仮想時間のうちに届く', async () => {
    const { config, c1 } = queueDevices()
    const result = await sim.start(config)

    expect(result.mode).toBe('virtual')
    expect(result.ports).toEqual({})
    expect(sim.mode).toBe('virtual')
    expect(events.filter(e => e.type === 'linkState').map(e => (e as { state: string }).state)).toEqual(['open'])

    await sim.send(c1.id, { text: 'hello' })
    await sim.send(c1.id, { hex: '01 02 FF' })

    // 送信と同時に（待たずに）受信まで処理される。TCP と違い、1回の送信が1回の受信として届く
    const data = events.filter(e => e.type === 'sent' || e.type === 'received')
      .map(e => `${e.type} ${toHex((e as { bytes: Uint8Array }).bytes)}`)
    expect(data).toEqual(['sent 68 65 6C 6C 6F', 'received 68 65 6C 6C 6F', 'sent 01 02 FF', 'received 01 02 FF'])
    const received = events.find(e => e.type === 'received')!
    expect(received.vt).toBeGreaterThan(-1)
    expect((received as { from: string }).from).toBe(config.nodes[0].id)
  })

  it('送ったデータがインタフェースの定義（#123）に合わなければ、送ったノードの注意として通信ログに出す', async () => {
    const { config, c1 } = queueDevices()
    const interfaces = parseInterfaces({ messages: { Door: { fields: { cmd: { type: 'string', values: ['lock', 'unlock'] } } } } })
    const checked = createSimHandlers(e => events.push(structuredClone(e)), { logDir: () => null, interfaces: () => interfaces })
    try {
      await checked.start(config)
      await checked.send(c1.id, { text: '{"msg":"Door","cmd":"open"}' })
      await checked.send(c1.id, { text: '{"msg":"Door","cmd":"lock"}' })
      await checked.send(c1.id, { text: 'PING' })
    } finally {
      await checked.stop()
    }
    expect(events.filter(e => e.type === 'error')).toMatchObject([
      { type: 'error', nodeId: config.nodes[0].id, message: '注意（インタフェース）: 「Door」の cmd は "lock" / "unlock" のどれかです（"open"）' },
    ])
  })

  it('インタフェースの定義ファイルに誤りがあれば、開始したときに通信ログで知らせる（#123）', async () => {
    const { config } = queueDevices()
    const checked = createSimHandlers(e => events.push(structuredClone(e)), { logDir: () => null, interfaces: () => parseInterfaces({ messages: 1 }) })
    await checked.start(config)
    await checked.stop()
    expect(events.filter(e => e.type === 'error').map(e => (e as { message: string }).message))
      .toEqual(['注意（インタフェース）: interfaces.yaml に誤りがあります（誤りのある定義は使いません）: messages に、メッセージを「名前: { fields: ... }」の形で書いてください'])
  })

  it('仮想時間は実時間に合わせて進む', async () => {
    const { config } = queueDevices()
    await sim.start(config)
    await new Promise(r => setTimeout(r, 150))
    expect(sim.runner.now).toBeGreaterThan(80)
  })

  it('通信ログは TCP と同じ形式で、時刻が仮想時間（vt）で記録される', async () => {
    const { config, c1 } = queueDevices()
    const { logFile } = await sim.start(config)
    await sim.send(c1.id, { text: 'Hello' })
    await sim.stop()

    const lines = readLines(logFile!)
    expect(lines.map(l => l.type)).toEqual(['start', 'linkState', 'sent', 'received', 'linkState', 'stop'])
    expect(lines[0].clock).toBe('virtual')
    expect(lines[2]).toMatchObject({ type: 'sent', from: 'Device1', to: 'Device2', connectionId: c1.id, size: 5, hex: '48 65 6C 6C 6F' })
    expect(lines.slice(1).every(l => typeof l.vt === 'number' && !('at' in l))).toBe(true)
    expect(lines[4].state).toBe('closed')
  })

  it('混在した構成では開始せず、エラーにする', async () => {
    const { config } = queueDevices()
    config.connections.push({ id: 'tcp1', from: config.nodes[1].id, to: config.nodes[0].id, transport: 'tcp' })
    await expect(sim.start(config)).rejects.toThrow(/同時に使えません/)
    expect(sim.mode).toBeNull()
  })

  it('存在しないコネクションへの送信・停止後の送信はエラー', async () => {
    const { config, c1 } = queueDevices()
    await sim.start(config)
    await expect(sim.send('nope', { text: 'x' })).rejects.toThrow(/見つかりません/)
    await sim.stop()
    await expect(sim.send(c1.id, { text: 'x' })).rejects.toThrow()
  })
})
