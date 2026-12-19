import { EventEmitter } from 'node:events'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

// デバイスホスト（testro2_host.c）とのやり取り。形式は testro2_host.c の先頭のコメントを参照

const MSG_RECEIVE = 0x01
const MSG_QUIT = 0x02
const MSG_INIT = 0x03
const MSG_TIMER = 0x04
const MSG_READY = 0x81
const MSG_RESULT = 0x82
const MSG_SEND = 0x83
const MSG_TIMER_SET = 0x84
const MSG_TIMER_CANCEL = 0x85
const MSG_DONE = 0x86
export const PROTOCOL_VERSION = 2

/** 起動（READY が届くまで）を待つ時間 */
const START_TIMEOUT_MS = 10_000
/** QUIT を送ってから終了を待つ時間。過ぎたら強制終了する */
const QUIT_TIMEOUT_MS = 3_000

/** 呼び出しの処理中に、ライブラリが testro2 の関数を呼んだ内容（呼んだ順） */
export type HostAction =
  | { type: 'send'; to: string; data: Uint8Array }
  | { type: 'timerSet'; id: number; ms: number; repeat: boolean }
  | { type: 'timerCancel'; id: number }

export type CallResult = {
  actions: HostAction[]
}

export type ReceiveResult = CallResult & {
  /** on_receive の戻り値 */
  ret: number
  /** 応答データ（ret > 0 のとき） */
  resp: Uint8Array
}

type HostEvents = {
  /** ユーザーのコードの標準出力・標準エラーへの出力（1行ずつ） */
  output: [string]
  /** プロセスが終了した。expected は testro2 が終了させた場合 true */
  exit: [{ code: number | null; signal: NodeJS.Signals | null; expected: boolean }]
}

export type DeviceHostOptions = {
  /** 子プロセスの環境変数（PATH に DLL の場所を足すなど） */
  env?: NodeJS.ProcessEnv
  cwd?: string
  /** 起動を待つ時間の上限（ms）。null は上限なし。既定 START_TIMEOUT_MS（デバッガを待つときは長くする。#69・#104） */
  startTimeoutMs?: number | null
  /** プロセスを起動した直後（READY を待つ前）に、プロセス ID を知らせる（#69。アタッチ先を先に示すため） */
  onSpawn?: (pid: number) => void
}

/** デバイスホストに、起動直後にデバッガを待たせる環境変数（#69。testro2_host.c を参照） */
export const WAIT_DEBUGGER_ENV = 'TESTRO2_WAIT_DEBUGGER'

type Pending = {
  actions: HostAction[]
  resolve: (r: ReceiveResult) => void
  reject: (e: Error) => void
}

const timeBytes = (now: number) => {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(BigInt(now))
  return b
}

/**
 * デバイスホスト（ユーザーのライブラリをリンクした実行ファイル）を子プロセスとして動かす。
 * 呼び出しは1件ずつ行い、返事（RESULT / DONE）を待ってから次を送る。
 */
export class DeviceHost extends EventEmitter<HostEvents> {
  private buffer = Buffer.alloc(0)
  private pending: Pending | null = null
  private exited = false
  private quitting = false
  private exitInfo = ''
  private readonly ready: Promise<void>
  /** 呼び出しを1件ずつ順に行うための待ち行列 */
  private chain: Promise<unknown> = Promise.resolve()
  private stderrRest = ''

  private constructor(private readonly child: ChildProcessWithoutNullStreams) {
    super()
    let onReady: () => void = () => {}
    let onFail: (e: Error) => void = () => {}
    this.ready = new Promise<void>((resolve, reject) => {
      onReady = resolve
      onFail = reject
    })
    // 起動前に失敗した場合に未処理の reject として扱われないようにする
    this.ready.catch(() => {})

    child.stdout.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk])
      this.parse(onReady)
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (text: string) => this.output(text))
    child.on('error', err => {
      this.exitInfo = err.message
      onFail(new Error(`ライブラリのプロセスを起動できませんでした: ${err.message}`))
    })
    child.on('exit', (code, signal) => {
      this.exited = true
      this.flushOutput()
      this.exitInfo = signal ? `シグナル ${signal}` : `終了コード ${code}`
      const error = new Error(`ライブラリのプロセスが終了しました（${this.exitInfo}）`)
      onFail(error)
      this.pending?.reject(error)
      this.pending = null
      this.emit('exit', { code, signal, expected: this.quitting })
    })
    // 子プロセスが先に終了していると書き込みでエラーになる。exit で扱うのでここでは無視する
    child.stdin.on('error', () => {})
  }

  /** 実行ファイルを起動し、READY が届くまで待つ */
  static async start(exePath: string, options: DeviceHostOptions = {}): Promise<DeviceHost> {
    const child = spawn(exePath, [], { env: options.env, cwd: options.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const host = new DeviceHost(child)
    if (child.pid !== undefined) options.onSpawn?.(child.pid)
    const limit = options.startTimeoutMs === undefined ? START_TIMEOUT_MS : options.startTimeoutMs
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        host.ready,
        new Promise<never>((_, reject) => {
          if (limit !== null) {
            timer = setTimeout(() => reject(new Error('ライブラリのプロセスが起動しませんでした（応答がありません）')), limit)
          }
        }),
      ])
    } catch (err) {
      host.kill()
      throw err
    } finally {
      clearTimeout(timer)
    }
    return host
  }

  get running(): boolean {
    return !this.exited
  }

  /** プロセス ID（gdb -p でアタッチするため。#68） */
  get pid(): number {
    return this.child.pid ?? 0
  }

  /** 開始時に testro2_init（ある場合）を呼ぶ */
  init(now: number): Promise<CallResult> {
    return this.call(MSG_INIT, timeBytes(now))
  }

  /** on_receive を呼ぶ */
  receive(now: number, from: string, data: Uint8Array): Promise<ReceiveResult> {
    const name = Buffer.from(from, 'utf8')
    if (name.length > 0xffff) return Promise.reject(new Error('送信元の名前が長すぎます'))
    const head = Buffer.alloc(2)
    head.writeUInt16LE(name.length)
    return this.call(MSG_RECEIVE, Buffer.concat([timeBytes(now), head, name, Buffer.from(data)]))
  }

  /** 登録されたタイマーの関数を呼ぶ */
  timer(now: number, id: number): Promise<CallResult> {
    const body = Buffer.alloc(4)
    body.writeUInt32LE(id)
    return this.call(MSG_TIMER, Buffer.concat([timeBytes(now), body]))
  }

  /**
   * 正常終了させる（gcov のカバレッジを出力させるため）。timeoutMs 待っても終わらなければ強制終了する。
   * 自分で終了したら true、強制終了したら false を返す（すでに終了していたら true）
   */
  async quit(timeoutMs = QUIT_TIMEOUT_MS): Promise<boolean> {
    if (this.exited) return true
    this.quitting = true
    const exited = new Promise<void>(resolve => this.once('exit', () => resolve()))
    this.write(MSG_QUIT, Buffer.alloc(0))
    this.child.stdin.end()
    let forced = false
    const timer = setTimeout(() => {
      forced = true
      this.kill()
    }, timeoutMs)
    await exited
    clearTimeout(timer)
    return !forced
  }

  /** 強制終了する */
  kill(): void {
    if (this.exited) return
    this.quitting = true
    this.child.kill()
  }

  /** 呼び出しを送り、返事（RESULT / DONE）までに届いた指示と結果を返す。前の呼び出しが終わってから送る */
  private call(type: number, payload: Buffer): Promise<ReceiveResult> {
    const run = () => new Promise<ReceiveResult>((resolve, reject) => {
      if (this.exited) {
        reject(new Error(`ライブラリのプロセスは終了しています（${this.exitInfo}）`))
        return
      }
      this.pending = { actions: [], resolve, reject }
      this.write(type, payload)
    })
    const p = this.chain.then(run, run)
    this.chain = p.catch(() => {})
    return p
  }

  private write(type: number, payload: Buffer) {
    const header = Buffer.alloc(5)
    header[0] = type
    header.writeUInt32LE(payload.length, 1)
    this.child.stdin.write(Buffer.concat([header, payload]))
  }

  private parse(onReady: () => void) {
    while (this.buffer.length >= 5) {
      const type = this.buffer[0]
      const len = this.buffer.readUInt32LE(1)
      if (this.buffer.length < 5 + len) return
      const payload = this.buffer.subarray(5, 5 + len)
      this.buffer = this.buffer.subarray(5 + len)
      this.handle(type, payload, onReady)
    }
  }

  private handle(type: number, payload: Buffer, onReady: () => void) {
    if (type === MSG_READY) {
      const version = payload.length >= 4 ? payload.readUInt32LE(0) : 0
      if (version !== PROTOCOL_VERSION) {
        this.output(`[testro2] デバイスホストのプロトコルのバージョンが違います（${version}）\n`)
      }
      onReady()
      return
    }
    const pending = this.pending
    if (!pending) return

    switch (type) {
      case MSG_SEND: {
        const toLen = payload.readUInt16LE(0)
        pending.actions.push({
          type: 'send',
          to: payload.subarray(2, 2 + toLen).toString('utf8'),
          data: new Uint8Array(payload.subarray(2 + toLen)),
        })
        break
      }
      case MSG_TIMER_SET:
        pending.actions.push({ type: 'timerSet', id: payload.readUInt32LE(0), ms: payload.readUInt32LE(4), repeat: payload[8] === 1 })
        break
      case MSG_TIMER_CANCEL:
        pending.actions.push({ type: 'timerCancel', id: payload.readUInt32LE(0) })
        break
      case MSG_RESULT:
        this.pending = null
        pending.resolve({ actions: pending.actions, ret: payload.readInt32LE(0), resp: new Uint8Array(payload.subarray(4)) })
        break
      case MSG_DONE:
        this.pending = null
        pending.resolve({ actions: pending.actions, ret: 0, resp: new Uint8Array() })
        break
    }
  }

  /** 標準エラー（ユーザーの printf も含む）を1行ずつ output として通知する */
  private output(text: string) {
    const lines = (this.stderrRest + text).split(/\r?\n/)
    this.stderrRest = lines.pop() ?? ''
    for (const line of lines) this.emit('output', line)
  }

  private flushOutput() {
    if (this.stderrRest) this.emit('output', this.stderrRest)
    this.stderrRest = ''
  }
}
