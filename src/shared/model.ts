// renderer（Vue）と main（シミュレーション）で共用するデータモデル

/** ノードが模擬するデバイスの情報 */
export type DeviceInfo = {
  /** デバイス種別（例: 'ECU', 'Sensor', 'Stub'） */
  kind: string
  /** 待ち受けアドレス */
  host: string
  /** 待ち受けポート。0 は自動割り当て */
  port: number
  /**
   * 紐付けるライブラリ（MSYS2 UCRT64 の gcc でビルドした .a / .dll）。テスト対象のノードで使う。
   * Start のたびに testro2 のデバイスホストとリンクし、別プロセスで動かす
   */
  library?: LibraryRef
  /**
   * スタブ（#111）。外部のノードの簡単な動作（受信したら応答・周期送信）。上から順に調べる。
   * 内部キュー方式の構成でだけ動く
   */
  stub?: StubRule[]
}

export type LibraryRef = {
  /** ライブラリのファイルのパス */
  path: string
  /**
   * 起動時にデバッガを待つ（#69）。デバイスホストは起動直後、デバッガ（gdb）がアタッチされるまで待ってから
   * testro2_init などを呼ぶ。画面からの実行だけ。コマンドラインからの実行では待たない
   */
  waitDebugger?: boolean
}

/**
 * スタブのデータ（#111）。シナリオの DataSpec と同じ形（text / bytes / json のどれか1つ）。
 * json は unknown にしておく（再帰する型にすると、画面の ref の型を展開するときに深くなりすぎるため）
 */
export type StubData = { bytes: string } | { text: string } | { json: unknown }

/**
 * スタブの「受信したら応答」（#111）。from（ノードID。省略はすべて）から、when に一致する受信があれば、
 * 受けた時刻のうちに送信元へ reply を返す。when は書いた部分だけ比べる（省略は何でも）。
 * 合うルールが複数あれば、上にあるもの1つだけが返す
 */
export type StubReplyRule = { type: 'reply'; from?: string; when?: StubData; reply: StubData }
/** スタブの「周期送信」（#111）。periodMs ごとに to（ノードID）へ send を送る（最初は periodMs の時刻） */
export type StubEveryRule = { type: 'every'; periodMs: number; to: string; send: StubData }
/**
 * 「受信したら送信」（#122）。from（ノードID。省略はすべて）から、when に一致する受信があれば、
 * 受けた時刻のうちに to（ノードID）へ send を送る。send を省略すると、受け取ったデータをそのまま送る（転送）。
 * 応答と違い、合うルールはすべて送る（上から順に）。ゲートウェイのように、受けたデータを別のノードへ流す動作に使う
 */
export type StubSendRule = { type: 'send'; from?: string; when?: StubData; to: string; send?: StubData }
/**
 * コードを書かずに登録する動作のルール。
 * - 外部のノード：スタブ（#111）
 * - テスト対象のノード：モデル（#122）。ライブラリの代わりに、ルールで振る舞いを決める（設計の段階で、まだコードがないとき）
 */
export type StubRule = StubReplyRule | StubEveryRule | StubSendRule

/** ライブラリの指定を複製する（waitDebugger は true のときだけ持つ） */
export const copyLibraryRef = (lib: LibraryRef): LibraryRef =>
  ({ path: lib.path, ...(lib.waitDebugger ? { waitDebugger: true } : {}) })

/** 仮想デバイスを表すノード */
/**
 * ノードの役割。
 * - target: テスト対象。ユーザーのコード（.a / .dll）を載せる。シナリオからは直接操作・観測しない
 * - external: 外部。シナリオから操作（send）・観測（expect）する、システムの境界の外側のデバイス
 */
export type NodeRole = 'target' | 'external'

export const NODE_ROLES: readonly NodeRole[] = ['target', 'external']

export const NODE_ROLE_LABEL: Record<NodeRole, string> = {
  target: 'テスト対象',
  external: '外部',
}

/** 役割を書いていない（#34 より前に保存した）ファイルを読み込んだときの役割 */
export const DEFAULT_NODE_ROLE: NodeRole = 'target'

export type DeviceNode = {
  id: string
  name: string
  role: NodeRole
  // 以下は表示用
  x: number
  y: number
  /**
   * アイコン（#66）。組み込みのアイコンの ID（例 'gateway'）か、ユーザーの画像（.svg / .png）のパス。
   * 画像のパスは、プロジェクトのフォルダの下なら相対パス（ライブラリのパスと同じ）。省略は汎用のアイコン。
   * ノードの色分け（color）は #66 でなくした（アイコンで見分ける）
   */
  icon?: string
  device: DeviceInfo
}

/** 編集ダイアログで変更できる項目 */
export type NodeEdit = Pick<DeviceNode, 'name' | 'role' | 'icon' | 'device'>

/**
 * 通信方式。
 * - queue: 内部キュー（標準）。testro2 のプロセス内で受け渡し、仮想時間で動く。毎回同じ順序・同じ結果になる
 * - tcp: 実際の TCP ソケット。外部のプロセスや実機とつなぐ場合に使う（実時間で動く）
 */
export type Transport = 'queue' | 'tcp'

export const TRANSPORTS: readonly Transport[] = ['queue', 'tcp']

export const TRANSPORT_LABEL: Record<Transport, string> = {
  queue: '内部キュー',
  tcp: 'TCP',
}

/** 送信側ノードから受信側ノードへの接続 */
export type Connection = {
  id: string
  /** 送信側ノードID */
  from: string
  /** 受信側ノードID */
  to: string
  transport: Transport
  /**
   * 遅延（仮想時間の ms。#125）。送ったデータが、この時間だけ後に届く。両方の向きで同じ。
   * 内部キュー方式だけで使う（TCP 方式では使わない）。省略は 0（すぐ届く）
   */
  delayMs?: number
}

/** コネクションの遅延の上限（ms） */
export const MAX_CONNECTION_DELAY_MS = 60_000
/** 遅延として正しい値か（0〜上限の整数） */
export const isValidDelay = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_CONNECTION_DELAY_MS

export const DEFAULT_HOST = '127.0.0.1'

export const createId = (): string => crypto.randomUUID()

export const createDeviceNode = (
  params: Pick<DeviceNode, 'name' | 'x' | 'y' | 'icon'> & { role?: NodeRole; device?: Partial<DeviceInfo> }
): DeviceNode => ({
  id: createId(),
  name: params.name,
  role: params.role ?? DEFAULT_NODE_ROLE,
  x: params.x,
  y: params.y,
  ...(params.icon ? { icon: params.icon } : {}),
  device: {
    kind: params.device?.kind ?? 'Device',
    host: params.device?.host ?? DEFAULT_HOST,
    port: params.device?.port ?? 0,
    ...(params.device?.library ? { library: copyLibraryRef(params.device.library) } : {}),
    ...(params.device?.stub?.length ? { stub: JSON.parse(JSON.stringify(params.device.stub)) as StubRule[] } : {}),
  },
})

/**
 * ノード名に使える文字（#114）：英数字と - _ だけ。
 * ノード名はシナリオ・ライブラリ・実行ファイル名（host-<ノード名>）で文字列として使い、
 * バス（#65）のデータでは区切り文字で並べるため、それ以外の文字を使えないようにする
 */
export const NODE_NAME_PATTERN = /^[A-Za-z0-9_-]+$/
/** ノード名の決まりの説明（誤りのメッセージに使う） */
export const NODE_NAME_RULE = 'ノード名に使えるのは、英数字と - _ だけです'
/** ノード名として使えるか（空でなく、英数字と - _ だけ） */
export const isValidNodeName = (name: string): boolean => NODE_NAME_PATTERN.test(name)

/** names と重ならない名前にする（base、base_2、base_3 …。ノード名の決まりに合うよう _ でつなぐ） */
export const uniqueNodeName = (base: string, names: Iterable<string>): string => {
  const used = new Set(names)
  if (!used.has(base)) return base
  for (let i = 2; ; i++) if (!used.has(`${base}_${i}`)) return `${base}_${i}`
}

export const createConnection = (from: string, to: string, transport: Transport = 'queue'): Connection => ({
  id: createId(),
  from,
  to,
  transport,
})

// ---- シミュレーション（main プロセス）とのやりとり ----

/** コネクションの状態 */
export type LinkState = 'connecting' | 'open' | 'closed' | 'error'

/** 構成（ノードとコネクション）。シミュレーションはこの構成で動く */
export type SimConfig = {
  nodes: DeviceNode[]
  connections: Connection[]
}

/** 構成。保存・読み込みや画面との受け渡しで使う（SimConfig と同じ形） */
export type Architecture = SimConfig

/** 新しく起動したときの構成 */
/**
 * 新しいプロジェクトの構成（#64）。自動車の E/E アーキテクチャ（ゾーン型）を模している。
 *
 *    [Tester]                     診断ツール（外部）
 *       │
 *     [CGW]                       セントラルゲートウェイ（テスト対象）
 *     ╱   ╲
 * [ZoneFront] [ZoneRear]          ゾーン ECU（テスト対象）
 *   │    │        │
 * [Switch] [Lamp] [DoorLock]      スイッチ・ランプ・ドアロック（外部）
 *
 * コネクションは 1 対 1 なので、CAN のようなバスではなく、ゾーン型の中心（Ethernet などの 1 対 1 の接続）を模す。
 * ノード名はシナリオやライブラリ（red13/testro2-library-sample の cgw・zone_front・zone_rear）で使うため、英数字の短い名前にする
 */
export const createDefaultArchitecture = (): Architecture => {
  // アイコンは組み込みのアイコンセット（#66。src/shared/nodeIcons.ts）
  const external = (name: string, kind: string, icon: string, x: number, y: number) =>
    createDeviceNode({ name, x, y, icon, role: 'external', device: { kind } })
  const target = (name: string, kind: string, icon: string, x: number, y: number) =>
    createDeviceNode({ name, x, y, icon, role: 'target', device: { kind } })

  const tester = external('Tester', 'Tester', 'tester', 360, 30)
  const cgw = target('CGW', 'Gateway', 'gateway', 360, 170)
  const zoneFront = target('ZoneFront', 'ZoneECU', 'zone', 180, 310)
  const zoneRear = target('ZoneRear', 'ZoneECU', 'zone', 540, 310)
  const sw = external('Switch', 'Sensor', 'switch', 60, 450)
  const lamp = external('Lamp', 'Actuator', 'lamp', 280, 450)
  const doorLock = external('DoorLock', 'Actuator', 'lock', 540, 450)

  return {
    nodes: [tester, cgw, zoneFront, zoneRear, sw, lamp, doorLock],
    connections: [
      createConnection(tester.id, cgw.id),
      createConnection(cgw.id, zoneFront.id),
      createConnection(cgw.id, zoneRear.id),
      createConnection(sw.id, zoneFront.id),
      createConnection(zoneFront.id, lamp.id),
      createConnection(zoneRear.id, doorLock.id),
    ],
  }
}

/** 送信データ。テキスト（UTF-8）か HEX（例: '01 02 FF'）のどちらか */
export type SendData = { text: string } | { hex: string }

/**
 * main プロセスから通知されるイベント。at は発生した実際の時刻（ms）。
 * 仮想時間で実行したときは vt に仮想時間（ms）が入る
 */
export type SimEvent = (
  | { type: 'sent'; at: number; connectionId: string; from: string; to: string; bytes: Uint8Array }
  | { type: 'received'; at: number; connectionId: string | null; from: string | null; to: string; bytes: Uint8Array }
  | { type: 'linkState'; at: number; connectionId: string; state: LinkState; error?: string }
  | { type: 'error'; at: number; nodeId?: string; message: string }
  /** 故障の注入（#124）で、データを捨てた・化かした・ノードを止めたなど */
  | { type: 'fault'; at: number; nodeId?: string; connectionId?: string; message: string }
  /** ライブラリ（ユーザーのコード）の標準出力・標準エラーへの出力（1行） */
  | { type: 'output'; at: number; nodeId: string; text: string }
  /**
   * ライブラリを動かすデバイスホストを起動した（#68。gdb -p <pid> でアタッチするため）。
   * waiting はデバッガのアタッチを待っている（#69）。アタッチされて動き始めたら、waiting なしでもう一度届く
   */
  | { type: 'host'; at: number; nodeId: string; pid: number; exe: string; waiting?: boolean }
) & { vt?: number }

/**
 * シミュレーションの実行のしかた。コネクションの方式で決まる
 * - virtual: すべて内部キュー。仮想時間のエンジンで動かす
 * - tcp: すべて TCP。実時間で、各ノードが実際にポートを開く
 */
export type SimMode = 'virtual' | 'tcp'

export type SimStartResult = {
  mode: SimMode
  ports: Record<string, number>
  logFile: string | null
}

/** preload が window.sim として公開する API */
export type SimApi = {
  /**
   * main が持つ現在の構成で開始し、実行のしかた（mode）、ノードID → 実ポート の対応（TCP のときだけ）、
   * 通信ログのファイルパス（出力しない設定なら null）を返す
   */
  start(): Promise<SimStartResult>
  stop(): Promise<void>
  send(connectionId: string, data: SendData): Promise<void>
  /** イベントを購読する。戻り値の関数で購読解除 */
  onEvent(callback: (event: SimEvent) => void): () => void
}

// ---- アプリの設定 ----

export type AppSettings = {
  log: {
    /** 通信ログをファイルに出力するか */
    enabled: boolean
    /** 保存先フォルダ。空文字なら既定（アプリのデータフォルダ/logs） */
    dir: string
  }
  library: {
    /** ライブラリのリンクに使う gcc（MSYS2 UCRT64）の場所。空文字なら既定 */
    gccPath: string
    /**
     * カバレッジを取る（#70）。デバイスホストのリンクに gcov の実行時ライブラリ（-lgcov）を足し、
     * Stop のときにホストを1つずつ正常終了させる（.gcda を、ライブラリをビルドしたフォルダに書き出させる）
     */
    coverage: boolean
  }
  history: {
    /**
     * シナリオの実行結果を、シナリオごとに何件残すか（#84）。超えた古い結果は、次に結果を保存したときに削除する。
     * 0 は無制限（削除しない）
     */
    limit: number
  }
}

/** 実行結果の保持件数の既定値 */
export const DEFAULT_HISTORY_LIMIT = 100
/** 実行結果の保持件数で「無制限」を表す値 */
export const HISTORY_UNLIMITED = 0
/** 実行結果の保持件数に指定できる最大値（無制限は 0 で指定する） */
export const MAX_HISTORY_LIMIT = 100_000

/** 保持件数として正しい値か（0 = 無制限、または 1〜MAX_HISTORY_LIMIT の整数） */
export const isValidHistoryLimit = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_HISTORY_LIMIT

/**
 * 保持件数を next に変えると、残っている結果が削除されることがあるか（件数を減らす変更か）。
 * 無制限から件数ありに変えるのも、減らす変更として扱う
 */
export const reducesHistory = (current: number, next: number): boolean =>
  next !== HISTORY_UNLIMITED && (current === HISTORY_UNLIMITED || next < current)

export const DEFAULT_SETTINGS: AppSettings = {
  log: { enabled: true, dir: '' },
  library: { gccPath: '', coverage: false },
  history: { limit: DEFAULT_HISTORY_LIMIT },
}

export type SettingsPatch = {
  log?: Partial<AppSettings['log']>
  library?: Partial<AppSettings['library']>
  history?: Partial<AppSettings['history']>
}

/** preload が window.settings として公開する API */
export type SettingsApi = {
  /** 設定と、既定の通信ログ保存先・既定の gcc の場所を返す */
  get(): Promise<{ settings: AppSettings; defaultLogDir: string; defaultGccPath: string }>
  /** 設定を更新し、更新後の設定を返す */
  update(patch: SettingsPatch): Promise<AppSettings>
  /** gcc を選ぶダイアログを開き、選ばれたパスを返す（キャンセルなら null） */
  chooseGcc(): Promise<string | null>
  /** フォルダ選択ダイアログを開き、選ばれたパスを返す（キャンセルなら null） */
  chooseLogDir(): Promise<string | null>
  /** 通信ログの保存先フォルダを OS のファイルマネージャで開く */
  openLogDir(): Promise<void>
}

// ---- プロジェクト（構成の保存・読み込み） ----

/** main が持つ構成の状態 */
export type ProjectSnapshot = {
  architecture: Architecture
  /** 保存先・読み込み元のファイル。まだ保存していなければ null */
  filePath: string | null
  /** 最後に保存・読み込みしてから変更があるか */
  dirty: boolean
  /** 構成が変わるたびに増える番号 */
  revision: number
  /** シミュレーション実行中で、構成を変更できない */
  locked: boolean
}

/** 保存・読み込みの結果。canceled はダイアログでキャンセルされた */
export type ProjectFileResult = { canceled: boolean; snapshot: ProjectSnapshot }

/** preload が window.project として公開する API */
export type ProjectApi = {
  get(): Promise<ProjectSnapshot>
  /** 構成全体を置き換える。検証に通らなければエラー */
  update(architecture: Architecture): Promise<ProjectSnapshot>
  /** 現在のファイルに保存する。まだファイルがなければ保存先を選ぶ */
  save(): Promise<ProjectFileResult>
  saveAs(): Promise<ProjectFileResult>
  /** ファイルを選んで読み込む。未保存の変更があれば確認する */
  open(): Promise<ProjectFileResult>
  /** main で構成や状態が変わったら呼ばれる。戻り値で購読解除 */
  onChanged(callback: (snapshot: ProjectSnapshot) => void): () => void
  /** ライブラリ（.a / .dll）を選ぶダイアログを開き、選ばれたパスを返す（キャンセルなら null） */
  chooseLibrary(current?: string): Promise<string | null>
  /**
   * アイコンの画像（.svg / .png）をファイル選択ダイアログで選ぶ（#66）。キャンセルなら null。
   * プロジェクトのフォルダの下なら相対パスにして返す（ライブラリと同じ）
   */
  chooseIcon(current?: string): Promise<string | null>
  /** ユーザーの画像のアイコンを、画面に表示できる data URL にする（#66）。読めなければ失敗する */
  iconData(icon: string): Promise<string>
}
