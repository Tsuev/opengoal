<script setup lang="ts">
import { computed } from 'vue';
import { fmtMinutes } from '../lib/format';

const props = defineProps<{
  usedMinutes: number;
  capacityMinutes: number;
  freeMinutes?: number;
  reservePercent?: number;
}>();

const percentOfFree = computed(() => {
  const total = props.freeMinutes && props.freeMinutes > 0 ? props.freeMinutes : Math.max(props.capacityMinutes, props.usedMinutes, 1);
  return Math.min(100, Math.round((props.usedMinutes / total) * 100));
});
const capacityMarker = computed(() => {
  const total = props.freeMinutes && props.freeMinutes > 0 ? props.freeMinutes : Math.max(props.capacityMinutes, props.usedMinutes, 1);
  return Math.min(100, Math.round((props.capacityMinutes / total) * 100));
});
const over = computed(() => props.usedMinutes > props.capacityMinutes);
const reserveLeft = computed(() => Math.max(0, (props.freeMinutes ?? props.capacityMinutes) - props.usedMinutes));
</script>

<template>
  <div class="capacity">
    <div class="capacity-track" role="img" aria-label="Загрузка и резерв времени">
      <div class="capacity-fill" :class="{ over }" :style="{ width: percentOfFree + '%' }" />
      <div v-if="freeMinutes" class="capacity-marker" :style="{ left: capacityMarker + '%' }" />
    </div>
    <div class="capacity-legend">
      <span class="mono">{{ fmtMinutes(usedMinutes) }} запланировано</span>
      <span class="mono">план {{ fmtMinutes(capacityMinutes) }} · резерв {{ fmtMinutes(reserveLeft) }}</span>
    </div>
  </div>
</template>
