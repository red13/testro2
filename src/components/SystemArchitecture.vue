<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import {
  type DeviceNode,
  type Connection,
  type NodeColor,
  type NodeEdit,
  createDeviceNode,
  createConnection,
} from '../shared/model'
import NodeEditDialog from './NodeEditDialog.vue'

const initialNodes = [
  createDeviceNode({ name: 'Test Runner', x: 200, y: 150, color: 'primary', device: { kind: 'Runner' } }),
  createDeviceNode({ name: 'Testee', x: 500, y: 100, color: 'secondary', device: { kind: 'ECU' } }),
  createDeviceNode({ name: 'Stub', x: 500, y: 250, color: 'accent', device: { kind: 'Stub' } }),
]

const nodes = ref<DeviceNode[]>(initialNodes)

const connections = ref<Connection[]>([
  createConnection(initialNodes[0].id, initialNodes[1].id),
  createConnection(initialNodes[1].id, initialNodes[2].id),
])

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

const saveNodeEdit = (edit: NodeEdit) => {
  const target = editingNode.value
  if (target) {
    target.name = edit.name
    target.device = edit.device
  }
  editingNodeId.value = null
}

const hideContextMenu = () => {
  contextMenu.value.visible = false
}

const handleMenuAction = (action: string) => {
  if (action === 'delete') {
    if (contextMenu.value.type === 'node' && contextMenu.value.targetId !== null) {
      const id = contextMenu.value.targetId
      nodes.value = nodes.value.filter(n => n.id !== id)
      connections.value = connections.value.filter(c => c.from !== id && c.to !== id)
    } else if (contextMenu.value.type === 'connection' && contextMenu.value.targetId !== null) {
      const id = contextMenu.value.targetId
      connections.value = connections.value.filter(c => c.id !== id)
    }
  } else if (action === 'edit' && contextMenu.value.type === 'node') {
    editingNodeId.value = contextMenu.value.targetId
  } else if (action === 'connect' && contextMenu.value.type === 'node') {
    connectingFrom.value = contextMenu.value.targetId
  }
  hideContextMenu()
}

const addNode = () => {
  const colors: NodeColor[] = ['primary', 'secondary', 'accent']
  const color = colors[Math.floor(Math.random() * colors.length)]

  nodes.value.push(createDeviceNode({
    name: 'New Node',
    x: 100 + Math.random() * 200,
    y: 100 + Math.random() * 200,
    color,
  }))
}

const startDrag = (id: string, event: MouseEvent) => {
  if (connectingFrom.value !== null) return // don't drag if we are trying to connect
  draggingNode.value = id
  const target = nodes.value.find(n => n.id === id)
  if (target) {
    mouseOffset.value = {
      x: event.clientX - target.x,
      y: event.clientY - target.y
    }
  }
}

const onNodeClick = (id: string) => {
  if (connectingFrom.value !== null) {
    if (connectingFrom.value !== id) {
      connections.value.push(createConnection(connectingFrom.value, id))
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
    }
  }
}

const stopDrag = () => {
  draggingNode.value = null
}

const onGlobalClick = (e: MouseEvent) => {
  hideContextMenu()
  // if clicking outside a node while connecting, cancel connecting
  const target = e.target as HTMLElement
  if (!target.closest('.node') && connectingFrom.value !== null) {
    connectingFrom.value = null
  }
}

onMounted(() => {
  window.addEventListener('mousemove', onMouseMove)
  window.addEventListener('mouseup', stopDrag)
  window.addEventListener('click', onGlobalClick)
})

onUnmounted(() => {
  window.removeEventListener('mousemove', onMouseMove)
  window.removeEventListener('mouseup', stopDrag)
  window.removeEventListener('click', onGlobalClick)
})

const getComputedLines = () => {
  const lines = []
  
  for (const conn of connections.value) {
    const n1 = nodes.value.find(n => n.id === conn.from)
    const n2 = nodes.value.find(n => n.id === conn.to)
    if (n1 && n2) {
      lines.push({
        id: conn.id,
        x1: n1.x + 80, y1: n1.y + 30,
        x2: n2.x + 80, y2: n2.y + 30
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
      <h2 style="font-size: 1.1rem; flex: 1; color: var(--text-main); font-weight: 600;">Architecture Editor</h2>
      <button class="btn" @click="addNode">+ Add Node</button>
      <button class="btn btn-primary">Deploy Config</button>
    </div>

    <div class="canvas" @contextmenu.prevent>
      <div class="grid-bg"></div>

      <svg class="connections" width="100%" height="100%">
        <line v-for="line in getComputedLines()" :key="line.id"
              :x1="line.x1" :y1="line.y1" :x2="line.x2" :y2="line.y2"
              stroke="var(--accent)" stroke-width="3" stroke-dasharray="6 4"
              class="animated-line"
              style="pointer-events: auto; cursor: pointer;"
              @contextmenu.prevent.stop="openConnectionContextMenu(line.id, $event)" />
        
        <line v-if="getActiveLine()"
              :x1="getActiveLine()?.x1" :y1="getActiveLine()?.y1" 
              :x2="getActiveLine()?.x2" :y2="getActiveLine()?.y2"
              stroke="#f472b6" stroke-width="2" stroke-dasharray="4 4"
              class="animated-line" />
      </svg>

      <div v-for="node in nodes" :key="node.id"
           class="node"
           :class="['node-' + node.color, { dragging: draggingNode === node.id, connecting: connectingFrom === node.id }]"
           :style="{ left: node.x + 'px', top: node.y + 'px' }"
           @mousedown.left="startDrag(node.id, $event)"
           @click.stop="onNodeClick(node.id)"
           @contextmenu.prevent.stop="openNodeContextMenu(node.id, $event)">
        <div class="node-indicator"></div>
        <div class="node-label">
          <span class="node-name">{{ node.name }}</span>
          <span class="node-kind">{{ node.device.kind }}</span>
        </div>
      </div>
    </div>

    <!-- Context Menu -->
    <div v-if="contextMenu.visible"
         class="context-menu"
         :style="{ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }">
      
      <template v-if="contextMenu.type === 'node'">
        <div class="menu-item" @click="handleMenuAction('edit')">Edit Configuration</div>
        <div class="menu-item" @click="handleMenuAction('connect')">Connect Node</div>
        <div class="menu-divider"></div>
        <div class="menu-item text-danger" @click="handleMenuAction('delete')">Delete Node</div>
      </template>

      <template v-if="contextMenu.type === 'connection'">
        <div class="menu-item text-danger" @click="handleMenuAction('delete')">Delete Connection</div>
      </template>
    </div>

    <NodeEditDialog v-if="editingNode"
                    :key="editingNode.id"
                    :node="editingNode"
                    @save="saveNodeEdit"
                    @cancel="editingNodeId = null" />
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

.canvas {
  flex: 1;
  position: relative;
  overflow: hidden;
  user-select: none;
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

line.animated-line:hover {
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

.node-primary .node-indicator { background: var(--accent); box-shadow: 0 0 8px var(--accent); }
.node-secondary .node-indicator { background: #3b82f6; box-shadow: 0 0 8px #3b82f6; }
.node-accent .node-indicator { background: #10b981; box-shadow: 0 0 8px #10b981; }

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

.node-indicator {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  flex-shrink: 0;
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

.text-danger {
  color: #ef4444;
}

.text-danger:hover {
  background: rgba(239, 68, 68, 0.1);
}
</style>
