import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createSimHandlers, type SimHandlers } from './handlers'
import { toHex } from '../../src/shared/payload'
import { createConnection, createDeviceNode, type SimConfig, type SimEvent } from '../../src/shared/model'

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

/** 2台構成。preload と同じく JSON 経由のプレーンなオブジェクトにして渡す */
const twoDevices = () => {
  const d1 = createDeviceNode({ name: 'Device1', x: 0, y: 0, color: 'primary' })
  const d2 = createDeviceNode({ name: 'Device2', x: 0, y: 0, color: 'accent', device: { kind: 'ECU' } })
  const c1 = createConnection(d1.id, d2.id)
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
