<script setup lang="ts">
import { ref, watch } from 'vue'
const props = defineProps<{ file: File }>()
const url = ref('')
watch(
  () => props.file,
  (file, _, cleanup) => {
    const resource = URL.createObjectURL(file)
    url.value = resource
    cleanup(() => URL.revokeObjectURL(resource))
  },
  { immediate: true },
)
</script>
<template><img :src="url" loading="lazy" alt="" draggable="false" /></template>
