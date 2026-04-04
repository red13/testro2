<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'

const nodes = ref([
  { id: 1, name: 'Web Server', x: 200, y: 150, type: 'primary' },
  { id: 2, name: 'Database', x: 500, y: 100, type: 'secondary' },
  { id: 3, name: 'Test Runner', x: 500, y: 250, type: 'accent' }
])

const draggingNode = ref<number | null>(null)
const mouseOffset = ref({ x: 0, y: 0 })

const contextMenu = ref({ visible: false, x: 0, y: 0, nodeId: null as number | null })

const openContextMenu = (id: number, event: MouseEvent) => {
  contextMenu.value = {
    visible: true,
    x: event.clientX,
    y: event.clientY,
    nodeId: id
  }
}

const hideContextMenu = () => {
  contextMenu.value.visible = false
}

const handleMenuAction = (action: string) => {
  if (action === 'delete' && contextMenu.value.nodeId) {
    nodes.value = nodes.value.filter(n => n.id !== contextMenu.value.nodeId)
  }
  hideContextMenu()
}

const startDrag = (id: number, event: MouseEvent) => {
  draggingNode.value = id
  const target = nodes.value.find(n => n.id === id)
  if (target) {
    const elRect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    // Find the canvas offset manually or just use screen delta
    mouseOffset.value = {
      x: event.clientX - target.x,
      y: event.clientY - target.y
    }
  }
}

const onMouseMove = (event: MouseEvent) => {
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

onMounted(() => {
  window.addEventListener('mousemove', onMouseMove)
  window.addEventListener('mouseup', stopDrag)
  window.addEventListener('click', hideContextMenu)
})

onUnmounted(() => {
  window.removeEventListener('mousemove', onMouseMove)
  window.removeEventListener('mouseup', stopDrag)
  window.removeEventListener('click', hideContextMenu)
})

const getLines = () => {
  const n1 = nodes.value[0]
  const n2 = nodes.value[1]
  const n3 = nodes.value[2]
  return [
    { x1: n1.x + 160, y1: n1.y + 30, x2: n2.x, y2: n2.y + 30 },
    { x1: n1.x + 160, y1: n1.y + 30, x2: n3.x, y2: n3.y + 30 }
  ]
}
</script>

<template>
  <div class="architecture-board">
    <div class="board-toolbar">
      <h2 style="font-size: 1.1rem; flex: 1; color: var(--text-main); font-weight: 600;">Architecture Editor</h2>
      <button class="btn">+ Add Node</button>
      <button class="btn btn-primary">Deploy Config</button>
    </div>

    <div class="canvas">
      <div class="grid-bg"></div>

      <svg class="connections" width="100%" height="100%">
        <line v-for="(line, idx) in getLines()" :key="idx"
              :x1="line.x1" :y1="line.y1" :x2="line.x2" :y2="line.y2"
              stroke="var(--accent)" stroke-width="2" stroke-dasharray="6 4"
              class="animated-line" />
      </svg>

      <div v-for="node in nodes" :key="node.id"
           class="node"
           :class="['node-' + node.type, { dragging: draggingNode === node.id }]"
           :style="{ left: node.x + 'px', top: node.y + 'px' }"
           @mousedown.left="startDrag(node.id, $event)"
           @contextmenu.prevent="openContextMenu(node.id, $event)">
        <div class="node-indicator"></div>
        <span>{{ node.name }}</span>
      </div>
    </div>

    <!-- Context Menu -->
    <div v-if="contextMenu.visible"
         class="context-menu"
         :style="{ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }">
      <div class="menu-item" @click="handleMenuAction('edit')">Edit Configuration</div>
      <div class="menu-item" @click="handleMenuAction('connect')">Connect Node</div>
      <div class="menu-divider"></div>
      <div class="menu-item text-danger" @click="handleMenuAction('delete')">Delete Node</div>
    </div>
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

.node:active, .node.dragging {
  cursor: grabbing;
  box-shadow: 0 0 24px rgba(139, 92, 246, 0.4);
  border-color: var(--accent);
  z-index: 100;
}

.node:hover {
  border-color: rgba(255,255,255,0.2);
}

.node-primary .node-indicator { background: var(--accent); box-shadow: 0 0 8px var(--accent); }
.node-secondary .node-indicator { background: #3b82f6; box-shadow: 0 0 8px #3b82f6; }
.node-accent .node-indicator { background: #10b981; box-shadow: 0 0 8px #10b981; }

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
