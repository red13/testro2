<script setup lang="ts">
import { ref, computed, reactive } from 'vue'
import { type DeviceNode, type NodeEdit, type NodeRole, type StubRule, isValidNodeName, NODE_NAME_RULE, NODE_ROLES, NODE_ROLE_LABEL } from '../shared/model'
import { formToRule, ruleToForm, type StubRowForm } from '../shared/stub'
import StubEditor from './StubEditor.vue'
import { BUILTIN_ICONS, DEFAULT_ICON, isIconFile } from '../shared/nodeIcons'
import { iconError, iconUrl, reloadIcon } from '../state/icons'

/**
 * otherNames: ほかのノードの名前（名前の重複を防ぐため）
 * peers: このノードとつながっているノード（スタブの送信元・宛先に選べる。#111）
 */
const props = defineProps<{ node: DeviceNode; otherNames: string[]; peers: { id: string; name: string }[] }>()
const emit = defineEmits<{
  save: [edit: NodeEdit]
  cancel: []
}>()

// 編集はコピーに対して行い、保存時にだけ反映する
const name = ref(props.node.name)
const role = ref<NodeRole>(props.node.role)
const library = ref(props.node.device.library?.path ?? '')
/** 起動時にデバッガを待つ（#69） */
const waitDebugger = ref(props.node.device.library?.waitDebugger === true)
const libraryError = ref('')
/** アイコン（#66）。組み込みの ID か、ユーザーの画像のパス */
const icon = ref(props.node.icon ?? DEFAULT_ICON)
const iconChooseError = ref('')
const chooseIcon = async () => {
  iconChooseError.value = ''
  const p = typeof window !== 'undefined' ? window.project : undefined
  if (!p) {
    iconChooseError.value = 'ファイルの選択は Electron アプリとして起動したときだけ使えます'
    return
  }
  try {
    const chosen = await p.chooseIcon(isIconFile(icon.value) ? icon.value : undefined)
    if (chosen) {
      reloadIcon(chosen)
      icon.value = chosen
    }
  } catch (err) {
    iconChooseError.value = err instanceof Error ? err.message : String(err)
  }
}
/** ルール。外部のノードではスタブ（#111）、テスト対象のノードではモデル（#122）。フォームの行（入力欄の文字列のまま）で編集する */
const stubRows = reactive<StubRowForm[]>((props.node.device.stub ?? []).map(ruleToForm))
/**
 * テスト対象のノードの動かし方（#122）。ライブラリ（ユーザーのコード）か、ルール（モデル。コードがまだないとき）のどちらか。
 * 今ルールがあって、ライブラリがなければルール
 */
const runMode = ref<'library' | 'rules'>(!props.node.device.library && (props.node.device.stub?.length ?? 0) > 0 ? 'rules' : 'library')
/** ルールを使うか（外部のノード、またはルールで動かすテスト対象のノード） */
const usesRules = computed(() => role.value === 'external' || runMode.value === 'rules')
const peerIds = computed(() => new Set(props.peers.map(p => p.id)))
const stubResults = computed(() => stubRows.map(r => formToRule(r, peerIds.value)))

// ライブラリ（.a / .dll）をファイル選択ダイアログで選ぶ
const chooseLibrary = async () => {
  libraryError.value = ''
  const p = typeof window !== 'undefined' ? window.project : undefined
  if (!p) {
    libraryError.value = 'ファイルの選択は Electron アプリとして起動したときだけ使えます'
    return
  }
  try {
    const chosen = await p.chooseLibrary(library.value || undefined)
    if (chosen) library.value = chosen
  } catch (err) {
    libraryError.value = err instanceof Error ? err.message : String(err)
  }
}
const kind = ref(props.node.device.kind)
const host = ref(props.node.device.host)
const port = ref<number | string>(props.node.device.port)

const errors = computed(() => {
  const list: string[] = []
  if (name.value.trim() === '') list.push('名前を入力してください')
  else if (!isValidNodeName(name.value.trim())) list.push(NODE_NAME_RULE)
  else if (props.otherNames.includes(name.value.trim())) list.push('同じ名前のノードがあります（シナリオでノードを名前で指定するため、重複できません）')
  if (host.value.trim() === '') list.push('host を入力してください')
  const p = Number(port.value)
  if (String(port.value).trim() === '' || !Number.isInteger(p) || p < 0 || p > 65535) {
    list.push('port は 0〜65535 の整数で入力してください（0 = 自動）')
  }
  if (usesRules.value && stubResults.value.some(r => r.errors.length > 0)) {
    list.push(role.value === 'external' ? 'スタブの誤りを直してください' : 'ルールの誤りを直してください')
  }
  return list
})

const save = () => {
  if (errors.value.length > 0) return
  // ライブラリは、ライブラリで動かすテスト対象のノードだけに紐付ける
  const libraryPath = role.value === 'target' && runMode.value === 'library' ? library.value.trim() : ''
  // ルールは、外部のノード（スタブ）と、ルールで動かすテスト対象のノード（モデル）に設定する
  const stub: StubRule[] = usesRules.value ? stubResults.value.map(r => r.rule!) : []
  emit('save', {
    name: name.value.trim(),
    role: role.value,
    // 汎用のアイコンは書かない（省略と同じ）
    ...(icon.value !== DEFAULT_ICON ? { icon: icon.value } : {}),
    device: {
      kind: kind.value.trim(),
      host: host.value.trim(),
      port: Number(port.value),
      ...(libraryPath ? { library: { path: libraryPath, ...(waitDebugger.value ? { waitDebugger: true } : {}) } } : {}),
      ...(stub.length > 0 ? { stub } : {}),
    },
  })
}
</script>

<template>
  <div class="overlay" @click.self="emit('cancel')" @keydown.esc="emit('cancel')">
    <form class="dialog" :class="{ wide: usesRules }" @submit.prevent="save">
      <h3>Edit Configuration</h3>

      <label>
        <span>名前</span>
        <input v-model="name" autofocus placeholder="英数字と - _（例：ZoneFront）" />
      </label>
      <div class="role-row">
        <span>役割</span>
        <label v-for="r in NODE_ROLES" :key="r" class="role-option">
          <input v-model="role" type="radio" name="role" :value="r" />
          {{ NODE_ROLE_LABEL[r] }}
        </label>
      </div>
      <p class="role-hint">
        {{ role === 'target' ? 'ユーザーのコード（ライブラリ .a / .dll）、またはルール（モデル）で動かすデバイス。シナリオからは直接操作・観測しない' : 'シナリオから操作（send）・観測（expect）する、システムの外側のデバイス' }}
      </p>
      <div v-if="role === 'target'" class="role-row">
        <span>動かし方</span>
        <label class="role-option">
          <input v-model="runMode" type="radio" name="runMode" value="library" />
          ライブラリ
        </label>
        <label class="role-option">
          <input v-model="runMode" type="radio" name="runMode" value="rules" />
          ルール（モデル）
        </label>
      </div>
      <p v-if="role === 'target' && runMode === 'rules'" class="role-hint">
        コードを書かずに、受信への応答・受信したら送信・周期送信のルールで振る舞いを決めます。設計の段階でまだコードがないときに使い、実装ができたら「ライブラリ」に切り替えます（シナリオはそのまま使えます）
      </p>
      <div v-if="role === 'target' && runMode === 'library'" class="library-row">
        <span>ライブラリ</span>
        <input v-model="library" placeholder="MSYS2（UCRT64）の gcc でビルドした .a / .dll" :title="library" />
        <button type="button" class="btn btn-small" @click="chooseLibrary">選択…</button>
        <button v-if="library" type="button" class="btn btn-small" title="ライブラリを外す" @click="library = ''">×</button>
      </div>
      <p v-if="role === 'target' && runMode === 'library'" class="role-hint">
        Start のたびに testro2 のデバイスホストとリンクし、別プロセスで動かします（関数は testro2.h を参照）
      </p>
      <p v-if="libraryError" class="role-hint error-text">{{ libraryError }}</p>
      <div v-if="role === 'target' && runMode === 'library' && library" class="role-row">
        <span>デバッグ</span>
        <label class="role-option">
          <input v-model="waitDebugger" type="checkbox" />
          起動時にデバッガを待つ
        </label>
      </div>
      <p v-if="role === 'target' && runMode === 'library' && library && waitDebugger" class="role-hint">
        Start すると、通信ログに出る PID に gdb でアタッチ（gdb -p &lt;PID&gt;）して continue するまで、このノードは動き始めません。testro2_init にもブレークポイントを置けます。10 分以内にアタッチしないと、Start は失敗として終わります。コマンドラインからの実行では待ちません
      </p>
      <div class="icon-row">
        <span>アイコン</span>
        <div class="icon-choices">
          <button v-for="i in BUILTIN_ICONS" :key="i.id" type="button" class="icon-choice"
                  :class="{ selected: icon === i.id }" :title="i.label" @click="icon = i.id">
            <img :src="iconUrl(i.id)" :alt="i.label" />
          </button>
          <button type="button" class="icon-choice icon-file" :class="{ selected: isIconFile(icon) }"
                  title="画像（.svg / .png）を選ぶ" @click="chooseIcon">
            <img v-if="isIconFile(icon)" :src="iconUrl(icon)" alt="" />
            <span v-else>画像…</span>
          </button>
        </div>
      </div>
      <p v-if="isIconFile(icon)" class="role-hint">
        {{ icon }}<template v-if="iconError(icon)"><br /><span class="error-text">{{ iconError(icon) }}</span></template>
      </p>
      <p v-if="iconChooseError" class="role-hint error-text">{{ iconChooseError }}</p>
      <label>
        <span>kind</span>
        <input v-model="kind" placeholder="例: ECU, Sensor, Stub" />
      </label>
      <label>
        <span>host</span>
        <input v-model="host" />
      </label>
      <label>
        <span>port</span>
        <input v-model="port" type="number" min="0" max="65535" />
      </label>

      <StubEditor v-if="usesRules" :rows="stubRows" :peers="peers" :label="role === 'external' ? 'スタブ' : 'ルール'" />

      <ul v-if="errors.length > 0" class="errors">
        <li v-for="e in errors" :key="e">{{ e }}</li>
      </ul>

      <div class="actions">
        <button type="button" class="btn" @click="emit('cancel')">Cancel</button>
        <button type="submit" class="btn btn-primary" :disabled="errors.length > 0">Save</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 2000;
}

.dialog {
  background: rgba(24, 24, 27, 0.98);
  border: 1px solid var(--border-color);
  border-radius: 10px;
  padding: 24px;
  width: 440px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.6);
  color: var(--text-main);
  max-height: 90vh;
  overflow-y: auto;
}

/* アイコン（#66） */
.icon-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.icon-row > span {
  width: 72px;
  flex: none;
  padding-top: 8px;
  color: var(--text-muted);
  font-size: 0.85rem;
}

.icon-choices {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.icon-choice {
  width: 36px;
  height: 36px;
  padding: 4px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}

.icon-choice img {
  width: 24px;
  height: 24px;
  object-fit: contain;
}

.icon-choice.selected {
  border-color: var(--accent);
  background: rgba(255, 255, 255, 0.1);
}

.icon-file {
  width: auto;
  min-width: 36px;
  color: var(--text-muted);
  font-size: 0.75rem;
}

/* 外部のノードは、スタブの欄があるので広くする（#111） */
.dialog.wide {
  width: 560px;
}

h3 {
  margin: 0 0 4px;
  font-size: 1.05rem;
  font-weight: 600;
}

label {
  display: flex;
  align-items: center;
  gap: 12px;
}

.role-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.role-row > span {
  width: 72px;
  color: var(--text-muted);
  font-size: 0.85rem;
}

.role-option {
  gap: 4px;
  font-size: 0.9rem;
  cursor: pointer;
}

.role-option input {
  flex: none;
  width: 14px;
  height: 14px;
  padding: 0;
  accent-color: var(--accent);
  cursor: pointer;
}

.library-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.library-row > span {
  width: 72px;
  white-space: nowrap;
  flex: none;
  color: var(--text-muted);
  font-size: 0.85rem;
}

.library-row input {
  min-width: 0;
  font-size: 0.8rem;
}

.btn-small {
  padding: 5px 10px;
  font-size: 0.8rem;
  flex: none;
}

.error-text {
  color: #ef4444;
}

.role-hint {
  margin: -4px 0 0 84px;
  color: var(--text-muted);
  font-size: 0.75rem;
  line-height: 1.5;
}

label span {
  width: 72px;
  color: var(--text-muted);
  font-size: 0.85rem;
}

input {
  flex: 1;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-main);
  padding: 6px 10px;
  font-family: inherit;
  font-size: 0.9rem;
}

input:focus {
  outline: none;
  border-color: var(--accent);
}

.errors {
  margin: 0;
  padding-left: 18px;
  color: #ef4444;
  font-size: 0.8rem;
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}

.btn {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--border-color);
  color: var(--text-main);
  padding: 8px 16px;
  border-radius: 6px;
  cursor: pointer;
  font-family: inherit;
  font-size: 0.9rem;
}

.btn-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: white;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
