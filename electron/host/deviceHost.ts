import { EventEmitter } from 'node:events'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

// デバイスホスト（testro2_host.c）とのやり取り。形式は testro2_host.c の先頭のコメントを参照

const MSG_RECEIVE = 0x01
const MSG_QUIT = 0x02
const MSG_READY = 0x81
const MSG_RESULT = 0x82
const PROTOCOL_VERSION = 1

/** 起動（READY が届くまで）を待つ時間 */
const START_TIMEOUT_MS = 10_000
/** QUIT を送ってから終了を待つ時間。過ぎたら強制終了する */
const QUIT_TIMEOUT_MS = 3_000

export type ReceiveResult = {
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
}

/**
 * デバイスホスト（ユーザーのライブラリをリンクした実行ファイル）を子プロセスとして動かす。
 * 呼び出しは1件ずつ行い、返事を待ってから次を送る。
 */
export class DeviceHost extends EventEmitter<HostEvents> {
  private buffer = Buffer.alloc(0)
  private pending: { resolve: (r: ReceiveResult) => void; reject: (e: Error) => void } | null = null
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
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        host.ready,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('ライブラリのプロセスが起動しませんでした（応答がありません）')), START_TIMEOUT_MS)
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

  /** on_receive を呼び、結果を返す。前の呼び出しが終わってから送る */
  receive(from: string, data: Uint8Array): Promise<ReceiveResult> {
    const run = () => new Promise<ReceiveResult>((resolve, reject) => {
      if (this.exited) {
        reject(new Error(`ライブラリのプロセスは終了しています（${this.exitInfo}）`))
        return
      }
      const name = Buffer.from(from, 'utf8')
      if (name.length > 0xffff) {
        reject(new Error('送信元の名前が長すぎます'))
        return
      }
      const head = Buffer.alloc(2)
      head.writeUInt16LE(name.length)
      this.pending = { resolve, reject }
      this.write(MSG_RECEIVE, Buffer.concat([head, name, Buffer.from(data)]))
    })
    const p = this.chain.then(run, run)
    this.chain = p.catch(() => {})
    return p
  }

  /** 正常終了させる（gcov のカバレッジを出力させるため）。終わらなければ強制終了する */
  async quit(): Promise<void> {
    if (this.exited) return
    this.quitting = true
    const exited = new Promise<void>(resolve => this.once('exit', () => resolve()))
    this.write(MSG_QUIT, Buffer.alloc(0))
    this.child.stdin.end()
    const timer = setTimeout(() => this.kill(), QUIT_TIMEOUT_MS)
    await exited
    clearTimeout(timer)
  }

  /** 強制終了する */
  kill(): void {
    if (this.exited) return
    this.quitting = true
    this.child.kill()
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

      if (type === MSG_READY) {
        const version = payload.length >= 4 ? payload.readUInt32LE(0) : 0
        if (version !== PROTOCOL_VERSION) {
          this.output(`[testro2] デバイスホストのプロトコルのバージョンが違います（${version}）\n`)
        }
        onReady()
      } else if (type === MSG_RESULT && this.pending) {
        const ret = payload.readInt32LE(0)
        const resp = new Uint8Array(payload.subarray(4))
        const pending = this.pending
        this.pending = null
        pending.resolve({ ret, resp })
      }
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
