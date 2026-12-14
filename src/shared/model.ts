// renderer（Vue）と main（シミュレーション）で共用するデータモデル

/** 画面上でのノードの色分け */
export type NodeColor = 'primary' | 'secondary' | 'accent'

/** ノードが模擬するデバイスの情報 */
export type DeviceInfo = {
  /** デバイス種別（例: 'ECU', 'Sensor', 'Stub'） */
  kind: string
  /** 待ち受けアドレス */
  host: string
  /** 待ち受けポート。0 は自動割り当て */
  port: number
}

/** 仮想デバイスを表すノード */
export type DeviceNode = {
  id: string
  name: string
  // 以下は表示用
  x: number
  y: number
  color: NodeColor
  device: DeviceInfo
}

/** 編集ダイアログで変更できる項目 */
export type NodeEdit = Pick<DeviceNode, 'name' | 'device'>

/** 通信方式。まずは TCP のみ */
export type Transport = 'tcp'

/** 送信側ノードから受信側ノードへの接続 */
export type Connection = {
  id: string
  /** 送信側ノードID */
  from: string
  /** 受信側ノードID */
  to: string
  transport: Transport
}

export const DEFAULT_HOST = '127.0.0.1'

export const createId = (): string => crypto.randomUUID()

export const createDeviceNode = (
  params: Pick<DeviceNode, 'name' | 'x' | 'y' | 'color'> & { device?: Partial<DeviceInfo> }
): DeviceNode => ({
  id: createId(),
  name: params.name,
  x: params.x,
  y: params.y,
  color: params.color,
  device: {
    kind: params.device?.kind ?? 'Device',
    host: params.device?.host ?? DEFAULT_HOST,
    port: params.device?.port ?? 0,
  },
})

export const createConnection = (from: string, to: string): Connection => ({
  id: createId(),
  from,
  to,
  transport: 'tcp',
})
