<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { SealChatEmbed, type ChannelEmbedClient } from '@sealchat/channel-app-sdk'
import { appId, selection, transfer, uploader } from './queue'
import type { Row } from './source'
import Icon from './Icon.vue'
const props = defineProps<{ rows: Row[]; all: Row[]; loading: boolean }>()
const busy = defineModel<boolean>('busy', { required: true })
const results = defineModel<Record<string, string>>('results', { required: true })
const settings = ref(false),
  error = ref(''),
  instance = ref(''),
  targets = ref<{ instanceId: string; name: string }[]>([])
const options = reactive({
  compress: true,
  overlay: false,
  placements: false,
  placeholder: false,
  vision: false,
  root: '',
})
const control = reactive({ paused: false, cancelled: false })
const chosen = computed(() => selection(props.rows, props.all, options.placements))
const maps = computed(() => chosen.value.filter((i) => i.kind === 'map').length)
const missing = computed(() => chosen.value.filter((i) => !i.file).length)
const volume = computed(
  () =>
    [
      ...new Set(chosen.value.flatMap((r) => [r.file, r.portraitFile, options.overlay ? r.overlay : undefined])),
    ].reduce((n, f) => n + (f?.size || 0), 0) / 1048576,
)
const finished = computed(
  () => chosen.value.filter((i) => /^(完成|已存在|跳过|失败)/.test(results.value[i.key])).length,
)
const failed = computed(() => chosen.value.filter((i) => results.value[i.key]?.startsWith('失败')))
const skipped = computed(() => chosen.value.filter((i) => results.value[i.key]?.startsWith('跳过')).length)
const partial = computed(() => chosen.value.filter((i) => results.value[i.key]?.startsWith('完成，跳过')).length)
let client: ChannelEmbedClient, upload: ReturnType<typeof uploader>
let epoch = 0
async function discover() {
  const request = ++epoch
  error.value = ''
  try {
    if (!client) {
      client = await SealChatEmbed.connect()
      client.context.onChanged(() => {
        control.cancelled = true
        instance.value = ''
        targets.value = []
        void discover()
      })
      client.session.onClosed(() => {
        control.cancelled = true
        error.value = '会话已关闭，请重新打开应用'
      })
    }
    upload = uploader(client)
    const apps = await client.apps.list(appId)
    if (epoch !== request) return
    targets.value = apps.flatMap((a) => a.instances || []).filter((i) => i.scope === 'world')
    if (targets.value.length === 1) instance.value = targets.value[0].instanceId
    if (!targets.value.length) error.value = `VTT 不可用：${apps[0]?.status || '未安装'}`
  } catch (e: any) {
    if (epoch !== request) return
    targets.value = []
    instance.value = ''
    error.value =
      e.code === 'CAPABILITY_DENIED' || e.message === 'CAPABILITY_DENIED'
        ? '无法发现 VTT：请使用非只读成员会话，并确认宿主支持互操作、世界应用库已批准导入助手的跨应用权限。'
        : e.message || String(e)
  }
}
watch(instance, () => {
  results.value = {}
})
onMounted(discover)
onBeforeUnmount(() => {
  control.cancelled = true
  client?.close()
})
async function start(retry = false) {
  const rows = retry ? selection(failed.value, props.all, options.placements) : chosen.value
  if (!rows.length || busy.value || !instance.value) return
  settings.value = false
  busy.value = true
  error.value = ''
  control.paused = control.cancelled = false
  const session = epoch
  for (const row of rows) results.value[row.key] = '等待中'
  try {
    await transfer(client, instance.value, rows, { ...options }, control, upload, (r, s) => {
      if (session === epoch) results.value[r.key] = s
    })
  } catch (e: any) {
    error.value = e.message || String(e)
  } finally {
    if (session === epoch)
      for (const r of rows)
        if (results.value[r.key] === '等待中') results.value[r.key] = control.cancelled ? '已取消' : '未导入'
    busy.value = false
  }
}
</script>
<template>
  <Teleport defer to="#target">
    <select v-model="instance" :disabled="busy" aria-label="目标 VTT">
      <option value="">选择目标 VTT</option>
      <option v-for="t in targets" :value="t.instanceId" :key="t.instanceId">
        {{ t.name || 'SealChat VTT' }} · {{ t.instanceId }}
      </option>
    </select>
    <button title="重新发现 VTT" :disabled="busy" @click="discover"><Icon name="rotate-cw" :size="15" /></button>
  </Teleport>
  <div class="notice" v-if="settings">
    <label>目标根目录<input v-model="options.root" maxlength="64" placeholder="保留原目录" /></label>
    <label><input type="checkbox" v-model="options.compress" />压缩图片</label>
    <label><input type="checkbox" v-model="options.overlay" />合成前景</label>
    <label><input type="checkbox" v-model="options.placements" />放置场景棋子并导入关联角色</label>
    <label><input type="checkbox" v-model="options.placeholder" />缺图角色使用占位图</label>
    <label><input type="checkbox" v-model="options.vision" />启用动态视野</label>
    <span v-if="options.vision" class="warn">未分配共享视野前，玩家视图将全黑。</span>
  </div>
  <div class="notice warn" v-if="error" role="alert">{{ error }}</div>
  <footer>
    <span>{{ maps }} 张地图 · {{ chosen.length - maps }} 个角色 · 原图 {{ volume.toFixed(1) }} MiB</span>
    <span v-if="missing" class="warn">缺图 {{ missing }}</span>
    <small aria-live="polite" v-if="finished || busy"
      >{{ finished }} / {{ chosen.length }} · 跳过 {{ skipped }} · 失败 {{ failed.length }}
      <span v-if="partial" class="warn"> · {{ partial }} 张地图有棋子未放置</span>
    </small>
    <div class="commands">
      <template v-if="busy">
        <progress :value="finished" :max="chosen.length"></progress>
        <button @click="control.paused = !control.paused">{{ control.paused ? '继续' : '暂停' }}</button>
        <button @click="control.cancelled = true">取消</button>
      </template>
      <template v-else>
        <button v-if="failed.length" @click="start(true)">重试失败项</button>
        <button title="导入设置" :aria-expanded="settings" @click="settings = !settings">
          <Icon name="sliders-horizontal" />设置
        </button>
        <button class="primary" :disabled="loading || !instance || !chosen.length" @click="start()">
          <Icon name="upload" />开始导入
        </button>
      </template>
    </div>
  </footer>
</template>
