<script setup lang="ts">
import nodes from './icons.json'
const icons = nodes as unknown as Record<string, [string, Record<string, string>][]>
defineProps<{ name: string; size?: number }>()
</script>
<template>
  <svg
    :width="size || 18"
    :height="size || 18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <component v-for="([tag, props], i) in icons[name]" :is="tag" :key="i" v-bind="props" />
  </svg>
</template>
