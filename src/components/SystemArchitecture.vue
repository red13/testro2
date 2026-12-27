<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import {
  type NodeEdit,
  type LinkState,
  type Transport,
  TRANSPORT_LABEL,
  NODE_ROLE_LABEL,
  createDeviceNode,
  uniqueNodeName,
  createConnection,
} from '../shared/model'
import {
  nodes,
  connections,
  project,
  commitArchitecture,
  saveProject,
  saveProjectAs,
  openProject,
} from '../state/architecture'
import { simulation, startSimulation, stopSimulation } from '../state/simulation'
import { scenarioRun } from '../state/scenarioRun'
import NodeEditDialog from './NodeEditDialog.vue'
import ConnectionDelayDialog from './ConnectionDelayDialog.vue'
import { iconError, iconUrl } from '../state/icons'
import SendDataPanel from './SendDataPanel.vue'
import CommLogPanel from './CommLogPanel.vue'
import { commLog } from '../state/commLog'

// 実行中（開始・停止の処理中も含む）は構成を変更できない
// シナリオの実行中も、手動の Start・送信・構成の変更はできない
const locked = computed(() => simulation.status !== 'stopped' || scenarioRun.running !== null)
const isRunning = computed(() => simulation.status === 'running')
const modeLabel = computed(() => (simulation.mode === 'virtual' ? '仮想時間' : 'TCP'))

// 右クリックしたコネクションの方式（停止中のメニューで、いまの方式に印を付ける）
const contextTransport = computed(() =>
  contextMenu.value.type === 'connection'
    ? connections.value.find(c => c.id === contextMenu.value.targetId)?.transport ?? null
    : null)
// 右クリックしたコネクションの遅延（#125）
const contextDelay = computed(() =>
  (contextMenu.value.type === 'connection' ? connections.value.find(c => c.id === contextMenu.value.targetId)?.delayMs ?? 0 : 0))

const toggleSimulation = () => {
  if (simulation.status === 'stopped') {
    // 接続待ちの状態などは開始前に解除しておく
    connectingFrom.value = null
    editingNodeId.value = null
    void startSimulation()
  } else if (simulation.status === 'running') {
    void stopSimulation()
  }
}

// データ送信パネルで選んでいるコネクション
const sendingConnectionId = ref<string | null>(null)
const sendingRoute = computed(() => {
  const conn = connections.value.find(c => c.id === sendingConnectionId.value)
  if (!conn) return null
  const name = (id: string) => nodes.value.find(n => n.id === id)?.name ?? '?'
  return { connectionId: conn.id, fromName: name(conn.from), toName: name(conn.to) }
})

// 停止したら送信パネルを閉じる
watch(() => simulation.status, status => {
  if (status !== 'running') sendingConnectionId.value = null
})

const startButtonLabel = computed(() => ({
  stopped: '▶ Start',
  starting: 'Starting…',
  running: '■ Stop',
  stopping: 'Stopping…',
})[simulation.status])

const draggingNode = ref<string | null>(null)
const mouseOffset = ref({ x: 0, y: 0 })

const connectingFrom = ref<string | null>(null)
const mousePos = ref({ x: 0, y: 0 })

const contextMenu = ref({ visible: false, x: 0, y: 0, targetId: null as string | null, type: 'node' as 'node'|'connection' })

const openNodeContextMenu = (id: string, event: MouseEvent) => {
  contextMenu.value = {
    visible: true,
    x: event.clientX,
    y: event.clientY,
    targetId: id,
    type: 'node'
  }
}

const openConnectionContextMenu = (id: string, event: MouseEvent) => {
  contextMenu.value = {
    visible: true,
    x: event.clientX,
    y: event.clientY,
    targetId: id,
    type: 'connection'
  }
}

const editingNodeId = ref<string | null>(null)
const editingNode = computed(() => nodes.value.find(n => n.id === editingNodeId.value) ?? null)
/** 遅延（#125）を設定しているコネクション */
const delayConnectionId = ref<string | null>(null)
const delayConnection = computed(() => connections.value.find(c => c.id === delayConnectionId.value) ?? null)
const connectionTitle = (c: { from: string; to: string }) =>
  `${nodes.value.find(n => n.id === c.from)?.name ?? '?'} — ${nodes.value.find(n => n.id === c.to)?.name ?? '?'}`
const saveDelay = (delayMs: number) => {
  const target = delayConnection.value
  delayConnectionId.value = null
  if (!target || (target.delayMs ?? 0) === delayMs) return
  if (delayMs > 0) target.delayMs = delayMs
  else delete target.delayMs
  void commitArchitecture()
}

const saveNodeEdit = (edit: NodeEdit) => {
  const target = editingNode.value
  if (target) {
    target.name = edit.name
    target.role = edit.role
    if (edit.icon) target.icon = edit.icon
    else delete target.icon
    target.device = edit.device
    void commitArchitecture()
  }
  editingNodeId.value = null
}

/** ノードとつながっているノード（名前の順。スタブの送信元・宛先に選べる。#111） */
const peersOf = (id: string) => {
  const ids = new Set(connections.value.flatMap(c => (c.from === id ? [c.to] : c.to === id ? [c.from] : [])))
  return nodes.value.filter(n => ids.has(n.id)).map(n => ({ id: n.id, name: n.name })).sort((a, b) => a.name.localeCompare(b.name))
}

/** パスの最後の部分（ファイル名） */
const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p

// ツールバーに出すファイル名（未保存の変更があれば * を付ける）
const fileLabel = computed(() => {
  const name = project.filePath ? project.filePath.split(/[\\/]/).pop() : '無題'
  return `${project.dirty ? '* ' : ''}${name}`
})

const hideContextMenu = () => {
  contextMenu.value.visible = false
}

const handleMenuAction = (action: string) => {
  if (action === 'send' && contextMenu.value.type === 'connection' && isRunning.value) {
    sendingConnectionId.value = contextMenu.value.targetId
    hideContextMenu()
    return
  }
  if (locked.value) {
    hideContextMenu()
    return
  }
  if (action.startsWith('transport:') && contextMenu.value.type === 'connection') {
    const transport = action.slice('transport:'.length) as Transport
    const target = connections.value.find(c => c.id === contextMenu.value.targetId)
    if (target && target.transport !== transport) {
      target.transport = transport
      void commitArchitecture()
    }
  } else if (action === 'delay' && contextMenu.value.type === 'connection') {
    delayConnectionId.value = contextMenu.value.targetId
  } else if (action === 'delete') {
    if (contextMenu.value.type === 'node' && contextMenu.value.targetId !== null) {
      const id = contextMenu.value.targetId
      nodes.value = nodes.value.filter(n => n.id !== id)
      connections.value = connections.value.filter(c => c.from !== id && c.to !== id)
      void commitArchitecture()
    } else if (contextMenu.value.type === 'connection' && contextMenu.value.targetId !== null) {
      const id = contextMenu.value.targetId
      connections.value = connections.value.filter(c => c.id !== id)
      void commitArchitecture()
    }
  } else if (action === 'edit' && contextMenu.value.type === 'node') {
    editingNodeId.value = contextMenu.value.targetId
  } else if (action === 'connect' && contextMenu.value.type === 'node') {
    connectingFrom.value = contextMenu.value.targetId
  }
  hideContextMenu()
}

const addNode = () => {
  if (locked.value) return
  nodes.value.push(createDeviceNode({
    name: uniqueNodeName('NewNode', nodes.value.map(n => n.name)),
    x: Math.round(100 + Math.random() * 200),
    y: Math.round(100 + Math.random() * 200),
  }))
  void commitArchitecture()
}

const startDrag = (id: string, event: MouseEvent) => {
  if (connectingFrom.value !== null) return // don't drag if we are trying to connect
  draggingNode.value = id
  dragMoved = false
  const target = nodes.value.find(n => n.id === id)
  if (target) {
    mouseOffset.value = {
      x: event.clientX - target.x,
      y: event.clientY - target.y
    }
  }
}

const onNodeClick = (id: string) => {
  if (connectingFrom.value !== null && !locked.value) {
    const from = connectingFrom.value
    // 自分自身への接続と、同じ向きの重複したコネクションは作らない
    const exists = connections.value.some(c => c.from === from && c.to === id)
    if (from !== id && !exists) {
      connections.value.push(createConnection(from, id))
      void commitArchitecture()
    }
    connectingFrom.value = null
  }
}

const onMouseMove = (event: MouseEvent) => {
  const canvasEl = document.querySelector('.canvas')
  if (canvasEl) {
    const rect = canvasEl.getBoundingClientRect()
    mousePos.value = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top
    }
  }

  if (draggingNode.value !== null) {
    const target = nodes.value.find(n => n.id === draggingNode.value)
    if (target) {
      target.x = event.clientX - mouseOffset.value.x
      target.y = event.clientY - mouseOffset.value.y
      dragMoved = true
    }
  }
}

// ドラッグ中の位置は画面の中だけで持ち、ドラッグを終えたときに main に送る
let dragMoved = false

const stopDrag = () => {
  if (draggingNode.value !== null && dragMoved) void commitArchitecture()
  draggingNode.value = null
  dragMoved = false
}

const onGlobalClick = (e: MouseEvent) => {
  hideContextMenu()
  // if clicking outside a node while connecting, cancel connecting
  const target = e.target as HTMLElement
  // メニューの「Connect Node」のクリック自体はここにも届くので、キャンセル扱いにしない
  if (target.closest('.context-menu')) return
  if (!target.closest('.node') && connectingFrom.value !== null) {
    connectingFrom.value = null
  }
}

// 接続待ちのときの接続元ノード名（バナー表示用）
const connectingSourceName = computed(() =>
  nodes.value.find(n => n.id === connectingFrom.value)?.name ?? null)

// 接続待ちは Esc でキャンセル
const onKeyDown = (e: KeyboardEvent) => {
  if (e.key === 'Escape') connectingFrom.value = null
}

onMounted(() => {
  window.addEventListener('mousemove', onMouseMove)
  window.addEventListener('mouseup', stopDrag)
  window.addEventListener('click', onGlobalClick)
  window.addEventListener('keydown', onKeyDown)
})

onUnmounted(() => {
  window.removeEventListener('mousemove', onMouseMove)
  window.removeEventListener('mouseup', stopDrag)
  window.removeEventListener('click', onGlobalClick)
  window.removeEventListener('keydown', onKeyDown)
})

// 実行中のコネクションの状態ごとの線の色
const LINK_COLORS: Record<LinkState, string> = {
  connecting: '#facc15',
  open: 'var(--accent)',
  closed: '#71717a',
  error: '#ef4444',
}

const getComputedLines = () => {
  const lines = []

  for (const conn of connections.value) {
    const n1 = nodes.value.find(n => n.id === conn.from)
    const n2 = nodes.value.find(n => n.id === conn.to)
    if (n1 && n2) {
      // 停止中は従来どおりの表示。実行中は状態で色分けし、open のときだけ流れるアニメーションにする
      const state: LinkState | null = locked.value ? (simulation.links[conn.id] ?? 'connecting') : null
      lines.push({
        id: conn.id,
        x1: n1.x + 80, y1: n1.y + 30,
        x2: n2.x + 80, y2: n2.y + 30,
        color: state ? LINK_COLORS[state] : 'var(--accent)',
        animated: state === null || state === 'open',
        // 内部キューは実線、TCP は点線
        dash: conn.transport === 'tcp' ? '6 4' : undefined,
        // 送信した直後は線を強調表示する
        flashing: !!commLog.flashing[conn.id],
        // 遅延（#125）があれば、線の中ほどに表示する
        delay: conn.transport === 'queue' && (conn.delayMs ?? 0) > 0 ? conn.delayMs! : 0,
        title: `[${TRANSPORT_LABEL[conn.transport]}${conn.delayMs ? `・遅延 ${conn.delayMs}ms` : ''}] ` + (state
          ? `${n1.name} → ${n2.name}: ${state}${simulation.linkErrors[conn.id] ? `（${simulation.linkErrors[conn.id]}）` : ''}`
          : `${n1.name} → ${n2.name}`),
      })
    }
  }
  return lines
}

const getActiveLine = () => {
  if (connectingFrom.value === null) return null
  const source = nodes.value.find(n => n.id === connectingFrom.value)
  if (!source) return null
  return {
    x1: source.x + 80,
    y1: source.y + 30,
    x2: mousePos.value.x,
    y2: mousePos.value.y
  }
}
</script>

<template>
  <div class="architecture-board">
    <div class="board-toolbar">
      <h2 style="font-size: 1.1rem; color: var(--text-main); font-weight: 600;">Architecture Editor</h2>
      <span class="file-label" :title="project.filePath ?? 'まだ保存していません'">{{ fileLabel }}</span>
      <div class="file-actions">
        <button class="btn btn-small" :disabled="locked" title="プロジェクトファイルを開く" @click="openProject">Open</button>
        <button class="btn btn-small" title="プロジェクトを保存" @click="saveProject">Save</button>
        <button class="btn btn-small" title="名前を付けて保存" @click="saveProjectAs">Save As</button>
      </div>
      <span class="toolbar-spacer"></span>
      <span v-if="project.error" class="sim-error" :title="project.error">{{ project.error }}</span>
      <span v-else-if="simulation.error" class="sim-error" :title="simulation.error">{{ simulation.error }}</span>
      <span v-else-if="isRunning" class="sim-status">● Running（{{ modeLabel }}）</span>
      <span v-else-if="scenarioRun.running" class="sim-status">● シナリオ実行中</span>
      <button class="btn" :disabled="locked" @click="addNode">+ Add Node</button>
      <button class="btn"
              :class="isRunning ? 'btn-stop' : 'btn-primary'"
              :disabled="simulation.status === 'starting' || simulation.status === 'stopping' || scenarioRun.running !== null"
              @click="toggleSimulation">{{ startButtonLabel }}</button>
    </div>

    <div class="canvas" :class="{ 'is-connecting': connectingFrom !== null }" @contextmenu.prevent>
      <!-- 接続先の選択中であることを示すバナー -->
      <div v-if="connectingSourceName !== null" class="connect-banner">
        <span class="connect-dot"></span>
        <strong>{{ connectingSourceName }}</strong> から接続中 — 接続先のノードをクリック
        <span class="connect-cancel">Esc / 何もない所をクリックでキャンセル</span>
      </div>

      <div class="grid-bg"></div>

      <svg class="connections" width="100%" height="100%">
        <line v-for="line in getComputedLines()" :key="line.id"
              :x1="line.x1" :y1="line.y1" :x2="line.x2" :y2="line.y2"
              :stroke="line.color" stroke-width="3" :stroke-dasharray="line.dash"
              class="link-line"
              :class="{ 'animated-line': line.animated, flashing: line.flashing }"
              style="pointer-events: auto; cursor: pointer;"
              @contextmenu.prevent.stop="openConnectionContextMenu(line.id, $event)">
          <title>{{ line.title }}</title>
        </line>
        <template v-for="line in getComputedLines()" :key="line.id + '-delay'">
          <text v-if="line.delay > 0" :x="(line.x1 + line.x2) / 2" :y="(line.y1 + line.y2) / 2 - 6"
                class="delay-label" text-anchor="middle">{{ line.delay }}ms</text>
        </template>
        
        <line v-if="getActiveLine()"
              :x1="getActiveLine()?.x1" :y1="getActiveLine()?.y1" 
              :x2="getActiveLine()?.x2" :y2="getActiveLine()?.y2"
              stroke="#f472b6" stroke-width="2" stroke-dasharray="4 4"
              class="animated-line" />
      </svg>

      <div v-for="node in nodes" :key="node.id"
           class="node"
           :class="[{ dragging: draggingNode === node.id, connecting: connectingFrom === node.id, external: node.role === 'external' }]"
           :style="{ left: node.x + 'px', top: node.y + 'px' }"
           @mousedown.left="startDrag(node.id, $event)"
           @click.stop="onNodeClick(node.id)"
           @contextmenu.prevent.stop="openNodeContextMenu(node.id, $event)">
        <!-- アイコン（#66）。ユーザーの画像が読めないときは汎用のアイコンを出し、理由をマウスを乗せると出す -->
        <img class="node-icon" :src="iconUrl(node.icon)" alt="" draggable="false" :title="iconError(node.icon) ?? ''" />
        <div class="node-label">
          <span class="node-name">{{ node.name }}</span>
          <span class="node-kind">
            {{ node.device.kind }} · {{ NODE_ROLE_LABEL[node.role] }}<template v-if="node.role === 'target' && node.device.library"> · {{ fileName(node.device.library.path) }}<template v-if="node.device.library.waitDebugger"> · デバッガを待つ</template></template><template v-if="node.role === 'external' && node.device.stub?.length"> · スタブ {{ node.device.stub.length }} 件</template><template v-if="node.role === 'target' && !node.device.library && node.device.stub?.length"> · モデル（ルール {{ node.device.stub.length }} 件）</template><template v-if="simulation.ports[node.id]"> · :{{ simulation.ports[node.id] }}</template>
          </span>
          <!-- デバイスホストのプロセス ID（#68。gdb -p でアタッチするため）。実行中だけ -->
          <span v-if="locked && simulation.hosts[node.id]" class="node-pid" :title="simulation.hosts[node.id].exe">
            PID {{ simulation.hosts[node.id].pid }}<template v-if="simulation.hosts[node.id].waiting"> · アタッチ待ち</template>
          </span>
        </div>
      </div>

      <SendDataPanel v-if="sendingRoute"
                     :key="sendingRoute.connectionId"
                     v-bind="sendingRoute"
                     @close="sendingConnectionId = null" />
    </div>

    <CommLogPanel />

    <!-- Context Menu -->
    <div v-if="contextMenu.visible"
         class="context-menu"
         :style="{ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }">
      
      <template v-if="locked">
        <template v-if="contextMenu.type === 'connection' && isRunning">
          <div class="menu-item" @click="handleMenuAction('send')">Send Data</div>
          <div class="menu-divider"></div>
        </template>
        <div class="menu-item menu-disabled">実行中は編集できません（Stop してください）</div>
      </template>

      <template v-else-if="contextMenu.type === 'node'">
        <div class="menu-item" @click="handleMenuAction('edit')">Edit Configuration</div>
        <div class="menu-item" @click="handleMenuAction('connect')">Connect Node</div>
        <div class="menu-divider"></div>
        <div class="menu-item text-danger" @click="handleMenuAction('delete')">Delete Node</div>
      </template>

      <template v-else-if="contextMenu.type === 'connection'">
        <div class="menu-label">方式</div>
        <div class="menu-item" @click="handleMenuAction('transport:queue')">
          <span class="menu-check">{{ contextTransport === 'queue' ? '✓' : '' }}</span>内部キュー（仮想時間）
        </div>
        <div class="menu-item" @click="handleMenuAction('transport:tcp')">
          <span class="menu-check">{{ contextTransport === 'tcp' ? '✓' : '' }}</span>TCP（外部接続用）
        </div>
        <div class="menu-divider"></div>
        <div class="menu-item" @click="handleMenuAction('delay')">遅延を設定…（今 {{ contextDelay }}ms）</div>
        <div class="menu-divider"></div>
        <div class="menu-item text-danger" @click="handleMenuAction('delete')">Delete Connection</div>
      </template>
    </div>

    <NodeEditDialog v-if="editingNode"
                    :key="editingNode.id"
                    :node="editingNode"
                    :other-names="nodes.filter(n => n.id !== editingNode!.id).map(n => n.name)"
                    :peers="peersOf(editingNode.id)"
                    @save="saveNodeEdit"
                    @cancel="editingNodeId = null" />

    <ConnectionDelayDialog v-if="delayConnection"
                           :key="delayConnection.id"
                           :title="connectionTitle(delayConnection)"
                           :delay-ms="delayConnection.delayMs ?? 0"
                           :tcp="delayConnection.transport === 'tcp'"
                           @save="saveDelay"
                           @cancel="delayConnectionId = null" />
  </div>
</template>

<style scoped>
.architecture-board {
  height: calc(100vh - 160px);
  display: flex;
  flex-direction: column;
  background: var(--bg-panel);
  border: 1px solid var(--border-color);
  border-radius: 12px;
  overflow: hidden;
  box-shadow: 0 4px 20px rgba(0,0,0,0.3);
}

.board-toolbar {
  padding: 16px 24px;
  border-bottom: 1px solid var(--border-color);
  background: rgba(0,0,0,0.4);
  display: flex;
  align-items: center;
  gap: 12px;
}

.btn {
  background: rgba(255,255,255,0.05);
  border: 1px solid var(--border-color);
  color: var(--text-main);
  padding: 8px 16px;
  border-radius: 6px;
  cursor: pointer;
  font-family: inherit;
  font-size: 0.9rem;
  transition: all 0.2s;
}

.btn:hover {
  background: rgba(255,255,255,0.1);
}

.btn-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: white;
}

.btn-primary:hover {
  background: var(--accent-hover);
}

/* ツールバーの要素は縮めず、長いエラーメッセージの方を省略表示にする */
.board-toolbar > * {
  flex-shrink: 0;
  white-space: nowrap;
}

.board-toolbar > .sim-error {
  flex-shrink: 1;
  min-width: 0;
}

.file-label {
  color: var(--text-muted);
  font-size: 0.85rem;
  max-width: 220px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.file-actions {
  display: flex;
  gap: 4px;
}

.btn-small {
  padding: 4px 10px;
  font-size: 0.8rem;
}

.toolbar-spacer {
  flex: 1;
}

.btn-stop {
  background: #ef4444;
  border-color: #ef4444;
  color: white;
}

.btn-stop:hover {
  background: #dc2626;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.sim-status {
  color: #10b981;
  font-size: 0.85rem;
}

.sim-error {
  color: #ef4444;
  font-size: 0.85rem;
  max-width: 420px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.canvas {
  flex: 1;
  position: relative;
  overflow: hidden;
  user-select: none;
}

.canvas.is-connecting {
  cursor: crosshair;
}

/* 接続先にできるノード（接続元以外）は、マウスを乗せると強調する */
.canvas.is-connecting .node:not(.connecting) {
  cursor: pointer;
}

.canvas.is-connecting .node:not(.connecting):hover {
  outline: 2px dashed #f472b6;
  outline-offset: 3px;
  box-shadow: 0 0 16px rgba(244, 114, 182, 0.4);
}

.connect-banner {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 200;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  border: 1px solid #f472b6;
  border-radius: 999px;
  background: rgba(24, 24, 27, 0.95);
  box-shadow: 0 0 20px rgba(244, 114, 182, 0.35);
  color: var(--text-main);
  font-size: 0.9rem;
  white-space: nowrap;
  /* バナーの上のクリックも、何もない所のクリック（キャンセル）として扱う */
  pointer-events: none;
}

.connect-banner strong {
  color: #f472b6;
}

.connect-cancel {
  margin-left: 8px;
  color: var(--text-muted);
  font-size: 0.8rem;
}

.connect-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #f472b6;
  animation: pulse 1.2s ease-in-out infinite;
}

@keyframes pulse {
  50% { opacity: 0.3; }
}

.grid-bg {
  position: absolute;
  inset: 0;
  background-size: 30px 30px;
  background-image: radial-gradient(circle, rgba(255,255,255,0.08) 1px, transparent 1px);
}

.connections {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

line.link-line.flashing {
  stroke: #60a5fa;
  stroke-width: 6;
  filter: drop-shadow(0 0 8px #60a5fa);
}

/* コネクションの遅延（#125） */
.delay-label {
  fill: var(--text-muted);
  font-size: 11px;
  font-family: ui-monospace, monospace;
  pointer-events: none;
  paint-order: stroke;
  stroke: rgba(9, 9, 11, 0.9);
  stroke-width: 3px;
}

line.link-line:hover {
  stroke-width: 6;
  filter: drop-shadow(0 0 8px var(--accent));
}

.animated-line {
  animation: dash 5s linear infinite;
}

@keyframes dash {
  to {
    stroke-dashoffset: -100;
  }
}

.node {
  position: absolute;
  width: 160px;
  background: rgba(24, 24, 27, 0.95);
  backdrop-filter: blur(12px);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 16px;
  cursor: grab;
  color: var(--text-main);
  display: flex;
  align-items: center;
  gap: 12px;
  height: 60px;
  box-shadow: 0 4px 12px rgba(0,0,0,0.4);
  transition: box-shadow 0.2s, border-color 0.2s;
  box-sizing: border-box;
}

.node.connecting {
  border-color: #f472b6;
  box-shadow: 0 0 20px rgba(244, 114, 182, 0.4);
}

.node:active, .node.dragging {
  cursor: grabbing;
  box-shadow: 0 0 24px rgba(139, 92, 246, 0.4);
  border-color: var(--accent);
  z-index: 100;
}

.node:hover {
  border-color: rgba(255,255,255,0.3);
}


/* 外部のノード（システムの境界の外側）は枠を点線にする */
.node.external {
  border-style: dashed;
}

.node-label {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.node-name,
.node-kind {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.node-kind {
  font-size: 0.75rem;
  color: var(--text-muted);
}

.node-pid {
  font-size: 0.7rem;
  color: #c084fc;
  font-family: ui-monospace, monospace;
}

.node-icon {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  object-fit: contain;
  pointer-events: none;
  user-select: none;
}

.context-menu {
  position: fixed;
  background: rgba(24, 24, 27, 0.95);
  backdrop-filter: blur(16px);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 8px 0;
  min-width: 180px;
  box-shadow: 0 10px 40px rgba(0,0,0,0.6);
  z-index: 1000;
  display: flex;
  flex-direction: column;
}

.menu-item {
  padding: 10px 20px;
  cursor: pointer;
  color: var(--text-main);
  font-size: 0.9rem;
  transition: background 0.2s;
}

.menu-item:hover {
  background: rgba(255,255,255,0.08);
}

.menu-divider {
  height: 1px;
  background: var(--border-color);
  margin: 6px 0;
}

.menu-label {
  padding: 6px 16px 2px;
  font-size: 0.75rem;
  color: var(--text-muted);
}

.menu-check {
  display: inline-block;
  width: 16px;
  color: var(--accent);
}

.menu-disabled {
  color: var(--text-muted);
  cursor: default;
}

.menu-disabled:hover {
  background: transparent;
}

.text-danger {
  color: #ef4444;
}

.text-danger:hover {
  background: rgba(239, 68, 68, 0.1);
}
</style>
