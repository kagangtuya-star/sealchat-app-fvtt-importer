<script setup lang="ts">
import { ref } from 'vue'
import Photo from './Photo.vue'
import Icon from './Icon.vue'
import type { Row } from './source'
import type { Light } from './parser'
function sector(light: Light, size: number) {
  const r = Math.max(light.dim, light.bright) * size
  const angle = (light.angle * Math.PI) / 180
  const start = ((light.rotation - 90) * Math.PI) / 180 - angle / 2
  const point = (a: number) => `${light.x + r * Math.cos(a)} ${light.y + r * Math.sin(a)}`
  return `M${light.x} ${light.y} L${point(start)} A${r} ${r} 0 ${angle > Math.PI ? 1 : 0} 1 ${point(start + angle)} Z`
}
defineProps<{ row: Row; busy: boolean }>()
defineEmits<{ locate: [] }>()
const grid = ref(false),
  walls = ref(true),
  lights = ref(true),
  overlay = ref(true)
const zoom = ref(1),
  x = ref(0),
  y = ref(0)
function reset() {
  zoom.value = 1
  x.value = y.value = 0
}
function pan(e: PointerEvent) {
  if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) {
    x.value += e.movementX
    y.value += e.movementY
  }
}
</script>
<template>
  <h3>{{ row.name }}</h3>
  <div
    class="viewport"
    @pointerdown="($event.currentTarget as HTMLElement).setPointerCapture($event.pointerId)"
    @pointermove="pan"
    @wheel.prevent="zoom = Math.max(1, Math.min(10, zoom * Math.exp(-$event.deltaY / 500)))"
    @dblclick="reset"
  >
    <div class="plane" :style="{ transform: `translate(${x}px,${y}px) scale(${zoom})` }">
      <template v-if="row.kind === 'map' && row.width && row.height">
        <div
          class="paper"
          :style="{
            aspectRatio: `${row.width}/${row.height}`,
            width: `min(100cqw,${(100 * row.width) / row.height}cqh)`,
          }"
        >
          <Photo
            v-if="row.file"
            :file="row.file"
            :style="{
              transform: `rotate(${row.transform.rotation}deg) scale(${row.transform.sx},${row.transform.sy})`,
            }"
          />
          <Photo
            v-if="row.overlay && overlay"
            :file="row.overlay"
            :style="{
              transform: `rotate(${row.transform.rotation}deg) scale(${row.transform.sx},${row.transform.sy})`,
            }"
          />
          <svg :viewBox="`0 0 ${row.width} ${row.height}`">
            <pattern
              id="grid"
              patternUnits="userSpaceOnUse"
              :x="row.grid.x"
              :y="row.grid.y"
              :width="row.grid.size"
              :height="row.grid.size"
            >
              <path
                :d="`M0 ${row.grid.size}V0H${row.grid.size}`"
                fill="none"
                stroke="#ffffff99"
                vector-effect="non-scaling-stroke"
              />
            </pattern>
            <rect v-if="grid" width="100%" height="100%" fill="url(#grid)" />
            <g v-if="lights" fill-opacity=".32">
              <g v-for="(l, i) in row.lights" :key="i" :fill="l.off ? 'none' : l.color" stroke="#ffd275">
                <path v-if="l.angle < 360" :d="sector(l, row.grid.size)" vector-effect="non-scaling-stroke" />
                <circle
                  v-else
                  :cx="l.x"
                  :cy="l.y"
                  :r="Math.max(l.dim, l.bright) * row.grid.size"
                  vector-effect="non-scaling-stroke"
                />
              </g>
            </g>
            <g v-if="walls">
              <line
                v-for="(w, i) in row.walls"
                :key="i"
                :x1="w[0]"
                :y1="w[1]"
                :x2="w[2]"
                :y2="w[3]"
                :stroke="['#72ffcb', '#ffc452', '#69c7ff'][w[4]]"
                stroke-width="1.5"
                vector-effect="non-scaling-stroke"
              />
            </g>
          </svg>
        </div>
      </template>
      <Photo v-else-if="row.file" :file="row.file" />
      <Icon v-else name="image" :size="44" />
    </div>
  </div>
  <div class="tools">
    <button title="缩小" @click="zoom = Math.max(1, zoom / 1.4)"><Icon name="minus" /></button>
    <button title="适合窗口" @click="reset"><Icon name="focus" /></button>
    <button title="放大" @click="zoom = Math.min(10, zoom * 1.4)"><Icon name="plus" /></button>
    <button :disabled="busy" @click="$emit('locate')"><Icon name="replace" />定位图片</button>
  </div>
  <template v-if="row.kind === 'map'">
    <div class="tools">
      <label v-if="row.grid.type === 'square'"><input type="checkbox" v-model="grid" />网格</label>
      <label><input type="checkbox" v-model="walls" />墙体</label>
      <label><input type="checkbox" v-model="lights" />光照</label>
      <label v-if="row.overlay"><input type="checkbox" v-model="overlay" />前景</label>
    </div>
    <p>
      {{ row.width }} × {{ row.height }} px ·
      {{ row.grid.type === 'none' ? '无网格' : `${row.grid.size} px / ${row.grid.distance} ${row.grid.unit}` }}
    </p>
    <p>{{ row.walls.length }} 段墙 · {{ row.lights.length }} 光源 · {{ row.placements.length }} 棋子</p>
    <p class="warn" v-if="row.foreground && !row.overlay">缺少前景：{{ row.foreground }}</p>
  </template>
  <template v-else>
    <p>{{ row.type }} · {{ row.width }} × {{ row.height }} 格</p>
    <p v-if="row.hp">
      HP {{ row.hp.value }} / {{ row.hp.max }} <span v-if="row.hp.temp">临时 +{{ row.hp.temp }}</span>
    </p>
    <Photo class="portrait" v-if="row.portraitFile && row.portraitFile !== row.file" :file="row.portraitFile" />
  </template>
  <p>{{ [row.group, ...row.path].join(' / ') }}</p>
  <p :class="{ warn: !row.file }">{{ row.file?.name || `缺图：${row.paths.find(Boolean) || '未指定图片'}` }}</p>
  <p class="warn" v-for="issue in row.warnings" :key="issue">{{ issue }}</p>
</template>
