<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import Icon from './Icon.vue'
import Photo from './Photo.vue'
import Preview from './Preview.vue'
import Transfer from './Transfer.vue'
import { dropped, folders, link, scan, type Row } from './source'
import type { Files } from './database'

const picker = ref<HTMLInputElement>(),
  extra = ref<HTMLInputElement>(),
  locate = ref<HTMLInputElement>()
const data = shallowRef<Awaited<ReturnType<typeof scan>>>(),
  rows = shallowRef<Row[]>([])
const manual = new Map<string, File>(),
  selected = ref(new Set<string>()),
  collapsed = ref(new Set<string>())
const loading = ref(false),
  busy = ref(false),
  message = ref(''),
  pane = ref(''),
  cards = ref(false)
const query = ref(''),
  filter = ref(''),
  folder = ref(''),
  active = ref('')
const tree = computed(() => folders(rows.value))
const nodes = computed(() => tree.value.filter((n) => !n.parents.some((id) => collapsed.value.has(id))))
const current = computed(() => tree.value.find((n) => n.id === folder.value))
const shown = computed(() =>
  (current.value?.items || rows.value).filter(
    (r) =>
      (!filter.value ||
        filter.value === r.kind ||
        (filter.value === 'missing' && !r.file) ||
        (filter.value === 'selected' && selected.value.has(r.key))) &&
      r.name.toLowerCase().includes(query.value.trim().toLowerCase()),
  ),
)
const item = computed(() => shown.value.find((r) => r.key === active.value) || shown.value[0])
const chosen = computed(() => rows.value.filter((i) => selected.value.has(i.key)))
const locked = computed(() => busy.value || loading.value)
const results = ref<Record<string, string>>({})
function browse(id: string) {
  folder.value = id
  pane.value = filter.value = query.value = ''
}
function changeFilter(event: Event) {
  const kind = (event.target as HTMLSelectElement).value
  filter.value = kind
  const node = current.value
  if (!node || (kind !== 'map' && kind !== 'token') || node.items.some((row) => row.kind === kind)) return
  // Map and actor folders are separate trees, even when their names match.
  const source = node.parents[0] || node.id
  const branch = tree.value.find(
    (n) => n.parents.length === 1 && n.parents[0] === source && n.items[0]?.kind === kind,
  )
  folder.value = branch?.id || ''
}
function preview(key: string) {
  active.value = key
  pane.value = 'details'
}
function count(list: Row[]) {
  return list.filter((i) => selected.value.has(i.key)).length
}
function toggle(list: Row[]) {
  const remove = count(list) === list.length
  for (const row of list) remove ? selected.value.delete(row.key) : selected.value.add(row.key)
}
function relink() {
  const d = data.value!
  rows.value = link(d.items, d.files, d.pkg, manual)
}
async function open(input: Files | Promise<Files>) {
  if (locked.value) return
  loading.value = true
  message.value = ''
  try {
    data.value = await scan(await input)
    manual.clear()
    relink()
    const world = rows.value.some((i) => i.source === 'world')
    selected.value = new Set(
      rows.value.filter((r) => !r.duplicate && (r.source === 'world' || !world)).map((r) => r.key),
    )
    folder.value = query.value = filter.value = active.value = pane.value = ''
    collapsed.value.clear()
    results.value = {}
    message.value = data.value.warnings.join('；')
  } catch (e) {
    message.value = String(e)
  } finally {
    loading.value = false
  }
}
function choose(e: Event) {
  const input = e.target as HTMLInputElement
  const list = Array.from(input.files || [])
  input.value = ''
  if (!list.length || locked.value) return
  if (input === picker.value) return open(new Map(list.map((f) => [f.webkitRelativePath, f])))
  if (input === locate.value && item.value) manual.set(item.value.key, list[0])
  else
    for (const file of list) {
      const path = file.webkitRelativePath
      for (const key of [
        path,
        'modules/' + path,
        'systems/' + path,
        'worlds/' + path,
        path.slice(path.indexOf('/') + 1),
      ])
        if (!data.value!.files.has(key)) data.value!.files.set(key, file)
    }
  relink()
  for (const row of rows.value)
    if (row.file && results.value[row.key]?.startsWith('跳过')) delete results.value[row.key]
}
function drop(e: DragEvent) {
  if (!locked.value && e.dataTransfer)
    open(
      dropped(
        Array.from(e.dataTransfer.items)
          .map((i) => i.webkitGetAsEntry())
          .filter(Boolean) as FileSystemEntry[],
      ),
    )
}
</script>
<template>
  <main @dragover.prevent @drop.prevent="drop" @keydown.esc="pane = ''">
    <input hidden type="file" webkitdirectory multiple ref="picker" @change="choose" />
    <input hidden type="file" webkitdirectory multiple ref="extra" @change="choose" />
    <input hidden type="file" accept="image/*" ref="locate" @change="choose" />
    <header>
      <h2><Icon name="layers" :size="22" />FVTT 导入助手</h2>
      <button :disabled="locked" @click="picker?.click()"><Icon name="folder" />打开目录</button>
      <button :disabled="locked || !data" @click="extra?.click()"><Icon name="folder-plus" />补充资源</button>
      <div id="target"></div>
    </header>
    <div v-if="message" role="alert" class="notice warn">
      {{ message }} <button title="关闭" @click="message = ''"><Icon name="x" /></button>
    </div>
    <div class="workspace" :class="pane">
      <nav>
        <div class="heading">
          数据源与文件夹<button class="compact" title="关闭" @click="pane = ''"><Icon name="x" /></button>
        </div>
        <button class="branch" :class="{ active: !folder }" @click="browse('')">
          <Icon name="layers" /><b>{{ data?.title || '本地资源' }}</b
          ><small>{{ rows.length }}</small>
        </button>
        <div
          v-for="node in nodes"
          :key="node.id"
          class="branch"
          :class="{ active: folder === node.id }"
          :style="{ paddingLeft: 6 + node.parents.length * 12 + 'px' }"
        >
          <button
            class="fold"
            :title="collapsed.has(node.id) ? '展开' : '折叠'"
            :disabled="!tree.some((n) => n.parents.at(-1) === node.id)"
            @click="collapsed.has(node.id) ? collapsed.delete(node.id) : collapsed.add(node.id)"
          >
            <Icon :name="collapsed.has(node.id) ? 'chevron-right' : 'chevron-down'" :size="14" />
          </button>
          <input
            type="checkbox"
            :aria-label="node.name"
            :disabled="locked"
            :checked="count(node.items) === node.items.length"
            :indeterminate="!!count(node.items) && count(node.items) < node.items.length"
            @change="toggle(node.items)"
          />
          <button :title="node.name" @click="browse(node.id)">
            <span>{{ node.name }}</span
            ><small>{{ node.items.length }}</small>
          </button>
        </div>
      </nav>
      <section>
        <div class="bar">
          <button class="compact" title="文件夹" @click="pane = 'tree'"><Icon name="folder" /></button>
          <select :value="filter" aria-label="筛选" @change="changeFilter">
            <option value="">全部资源</option>
            <option value="map">场景地图</option>
            <option value="token">角色</option>
            <option value="missing">缺少图片</option>
            <option value="selected">已勾选</option>
          </select>
          <label class="search"
            ><Icon name="search" :size="16" /><input type="search" placeholder="搜索名称" v-model="query"
          /></label>
          <button :title="cards ? '列表' : '缩略图'" @click="cards = !cards">
            <Icon :name="cards ? 'list' : 'grid-2x2'" />
          </button>
        </div>
        <div class="caption">
          <input
            type="checkbox"
            aria-label="全选当前列表"
            :disabled="locked || !shown.length"
            :checked="!!shown.length && count(shown) === shown.length"
            :indeterminate="!!count(shown) && count(shown) < shown.length"
            @change="toggle(shown)"
          />
          <span>{{ current?.name || '全部' }} · {{ shown.length }}</span
          ><small>状态</small>
        </div>
        <div v-if="!shown.length || loading" class="empty">
          <Icon :name="data ? 'search' : 'folder-input'" :size="50" />
          <h3>{{ loading ? '正在解析目录…' : data ? '没有匹配的资源' : '选择 FVTT 解压目录' }}</h3>
          <button v-if="!loading && !data" class="primary" @click="picker?.click()">
            <Icon name="folder" />打开本地目录
          </button>
        </div>
        <div v-else class="rows" :class="{ cards }">
          <div v-for="row in shown" :key="row.key" class="entry" :class="{ active: item === row }">
            <input
              type="checkbox"
              :aria-label="row.name"
              :disabled="locked"
              :checked="selected.has(row.key)"
              @change="toggle([row])"
            />
            <button @click="preview(row.key)">
              <Photo v-if="row.file" :file="row.file" /><Icon v-else :name="row.kind === 'map' ? 'map' : 'users'" />
              <span
                >{{ row.name
                }}<small
                  >{{ row.type }} · {{ row.width }} × {{ row.height }} {{ row.kind === 'map' ? 'px' : '格' }}</small
                ></span
              >
              <em
                :class="{
                  warn: results[row.key] ? /失败|跳过/.test(results[row.key]) : !row.file || row.warnings.length,
                }"
                :title="results[row.key]"
              >
                {{
                  results[row.key] ||
                  (row.duplicate ? '世界已包含' : !row.file ? '缺图' : row.warnings.length ? '需核对' : '就绪')
                }}
              </em>
            </button>
          </div>
        </div>
      </section>
      <aside>
        <div class="heading">
          资源预览<button class="compact" title="关闭" @click="pane = ''"><Icon name="x" /></button>
        </div>
        <Preview v-if="item" :key="item.key" :row="item" :busy="locked" @locate="locate?.click()" />
        <div v-else class="empty"><Icon name="image" :size="34" />未选择资源</div>
        <p v-if="item && results[item.key]">{{ results[item.key] }}</p>
      </aside>
    </div>
    <Transfer :rows="chosen" :all="rows" :loading="loading" v-model:busy="busy" v-model:results="results" />
  </main>
</template>
