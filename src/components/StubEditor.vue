<script setup lang="ts">
// コードを書かずに登録する動作のルール（外部のノードのスタブ #111・テスト対象のノードのモデル #122）を、フォームで編集する。
// rows は親（NodeEditDialog）が持つ配列で、ここでは中身を直接書き換える（保存するかは親が決める）
import { computed } from 'vue'
import { formToRule, newStubRow, STUB_DATA_KINDS, STUB_RULE_LABEL, type StubRowForm } from '../shared/stub'

const props = defineProps<{
  rows: StubRowForm[]
  /** 選べるノード（このノードとつながっているノード） */
  peers: { id: string; name: string }[]
  /** 見出し（外部のノードは「スタブ」、テスト対象のノードは「ルール」） */
  label?: string
}>()

const peerIds = computed(() => new Set(props.peers.map(p => p.id)))
/** 行ごとの誤り */
const rowErrors = computed(() => props.rows.map(r => formToRule(r, peerIds.value).errors))

const add = (type: StubRowForm['type']) => props.rows.push(newStubRow(type, props.peers[0]?.id ?? ''))
const remove = (i: number) => props.rows.splice(i, 1)
const move = (i: number, d: -1 | 1) => {
  const j = i + d
  if (j < 0 || j >= props.rows.length) return
  const [row] = props.rows.splice(i, 1)
  props.rows.splice(j, 0, row)
}
const placeholder = (kind: string, condition: boolean) =>
  (kind === 'json' ? '{"cmd":"unlock"}' : kind === 'bytes' ? (condition ? '01 ** ff' : '01 02 ff') : condition ? '空なら何でも' : 'OK')
</script>

<template>
  <div class="stub">
    <div class="stub-head">
      <span>{{ label ?? 'スタブ' }}</span>
      <button type="button" class="btn btn-small" :disabled="peers.length === 0" @click="add('reply')">+ {{ STUB_RULE_LABEL.reply }}</button>
      <button type="button" class="btn btn-small" :disabled="peers.length === 0" @click="add('send')">+ {{ STUB_RULE_LABEL.send }}</button>
      <button type="button" class="btn btn-small" :disabled="peers.length === 0" @click="add('every')">+ {{ STUB_RULE_LABEL.every }}</button>
    </div>
    <p v-if="peers.length === 0" class="hint">つながっているノードがありません。先にコネクションをつないでください</p>
    <p v-else-if="rows.length === 0" class="hint">
      受信への応答・受信したら送信・周期送信を、コードを書かずに登録できます（内部キュー方式の構成で動きます）
    </p>

    <div v-for="(row, i) in rows" :key="i" class="stub-row" :class="{ invalid: rowErrors[i].length > 0 }">
      <div class="row-title">
        <strong>{{ i + 1 }}. {{ STUB_RULE_LABEL[row.type] }}</strong>
        <span class="row-buttons">
          <button type="button" class="icon-btn" title="上へ" :disabled="i === 0" @click="move(i, -1)">↑</button>
          <button type="button" class="icon-btn" title="下へ" :disabled="i === rows.length - 1" @click="move(i, 1)">↓</button>
          <button type="button" class="icon-btn" title="削除" @click="remove(i)">✕</button>
        </span>
      </div>

      <template v-if="row.type === 'reply'">
        <div class="field">
          <span>送信元</span>
          <select v-model="row.from">
            <option value="">すべて</option>
            <option v-for="p in peers" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </div>
        <div class="field">
          <span>受信の条件</span>
          <select v-model="row.whenKind" class="kind">
            <option v-for="k in STUB_DATA_KINDS" :key="k" :value="k">{{ k }}</option>
          </select>
          <input v-model="row.whenText" :placeholder="placeholder(row.whenKind, true)" />
        </div>
        <div class="field">
          <span>応答</span>
          <select v-model="row.replyKind" class="kind">
            <option v-for="k in STUB_DATA_KINDS" :key="k" :value="k">{{ k }}</option>
          </select>
          <input v-model="row.replyText" :placeholder="placeholder(row.replyKind, false)" />
        </div>
      </template>

      <template v-else-if="row.type === 'send'">
        <div class="field">
          <span>送信元</span>
          <select v-model="row.from">
            <option value="">すべて</option>
            <option v-for="p in peers" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </div>
        <div class="field">
          <span>受信の条件</span>
          <select v-model="row.whenKind" class="kind">
            <option v-for="k in STUB_DATA_KINDS" :key="k" :value="k">{{ k }}</option>
          </select>
          <input v-model="row.whenText" :placeholder="placeholder(row.whenKind, true)" />
        </div>
        <div class="field">
          <span>宛先</span>
          <select v-model="row.to">
            <option v-for="p in peers" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </div>
        <div class="field">
          <span>送るデータ</span>
          <label class="forward">
            <input v-model="row.forward" type="checkbox" />
            受け取ったデータをそのまま
          </label>
        </div>
        <div v-if="!row.forward" class="field">
          <span></span>
          <select v-model="row.sendKind" class="kind">
            <option v-for="k in STUB_DATA_KINDS" :key="k" :value="k">{{ k }}</option>
          </select>
          <input v-model="row.sendText" :placeholder="placeholder(row.sendKind, false)" />
        </div>
      </template>

      <template v-else>
        <div class="field">
          <span>周期（ms）</span>
          <input v-model="row.periodMs" type="number" min="1" class="period" />
        </div>
        <div class="field">
          <span>宛先</span>
          <select v-model="row.to">
            <option v-for="p in peers" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </div>
        <div class="field">
          <span>送るデータ</span>
          <select v-model="row.sendKind" class="kind">
            <option v-for="k in STUB_DATA_KINDS" :key="k" :value="k">{{ k }}</option>
          </select>
          <input v-model="row.sendText" :placeholder="placeholder(row.sendKind, false)" />
        </div>
      </template>

      <ul v-if="rowErrors[i].length > 0" class="row-errors">
        <li v-for="e in rowErrors[i]" :key="e">{{ e }}</li>
      </ul>
    </div>
    <p v-if="rows.length > 1" class="hint">
      受信したら応答は、上から順に調べ、条件に合った最初の1つだけが返します。受信したら送信は、条件に合ったものがすべて送ります（上から順）
    </p>
  </div>
</template>

<style scoped>
.stub {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-top: 1px solid var(--border-color);
  padding-top: 10px;
}

.stub-head {
  display: flex;
  align-items: center;
  gap: 6px;
}

.stub-head > span {
  width: 72px;
  color: var(--text-muted);
  font-size: 0.85rem;
  margin-right: 6px;
}

.hint {
  margin: 0;
  color: var(--text-muted);
  font-size: 0.75rem;
  line-height: 1.5;
}

.stub-row {
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.stub-row.invalid {
  border-color: rgba(239, 68, 68, 0.6);
}

.row-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 0.85rem;
}

.row-buttons {
  display: flex;
  gap: 4px;
}

.icon-btn {
  background: transparent;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  color: var(--text-main);
  width: 24px;
  height: 22px;
  padding: 0;
  cursor: pointer;
  font-size: 0.75rem;
}

.icon-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.field {
  display: flex;
  align-items: center;
  gap: 6px;
}

.field > span {
  width: 76px;
  flex: none;
  color: var(--text-muted);
  font-size: 0.8rem;
}

.field input,
.field select {
  min-width: 0;
  flex: 1;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-main);
  padding: 4px 8px;
  font-family: inherit;
  font-size: 0.85rem;
}

.field select option {
  background: #18181b;
}

.field select.kind {
  flex: none;
  width: 72px;
}

.field input.period {
  flex: none;
  width: 110px;
}

.row-errors {
  margin: 0;
  padding-left: 18px;
  color: #ef4444;
  font-size: 0.75rem;
}

.btn {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--border-color);
  color: var(--text-main);
  border-radius: 6px;
  cursor: pointer;
  font-family: inherit;
}

.btn-small {
  padding: 4px 8px;
  font-size: 0.78rem;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.field label.forward {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.8rem;
  color: var(--text-main);
  cursor: pointer;
}

.field label.forward input {
  flex: none;
  width: auto;
  padding: 0;
}
</style>
