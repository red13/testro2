import { ref } from 'vue'
import { type DeviceNode, type Connection, createDeviceNode, createConnection } from '../shared/model'

// エディタの構成。コンポーネントの外に置き、タブを切り替えても消えないようにする

const initialNodes = [
  createDeviceNode({ name: 'Test Runner', x: 200, y: 150, color: 'primary', device: { kind: 'Runner' } }),
  createDeviceNode({ name: 'Testee', x: 500, y: 100, color: 'secondary', device: { kind: 'ECU' } }),
  createDeviceNode({ name: 'Stub', x: 500, y: 250, color: 'accent', device: { kind: 'Stub' } }),
]

export const nodes = ref<DeviceNode[]>(initialNodes)

export const connections = ref<Connection[]>([
  createConnection(initialNodes[0].id, initialNodes[1].id),
  createConnection(initialNodes[1].id, initialNodes[2].id),
])
