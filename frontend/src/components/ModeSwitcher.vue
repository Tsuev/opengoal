<script setup lang="ts">
// Mobile topbar keeps the mode name compact so it fits without horizontal scroll.
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { ChevronDown, Check } from 'lucide-vue-next';
import { useAppStore } from '../stores/app';

const app = useAppStore();
const open = ref(false);
const until = ref('');
const root = ref<HTMLElement | null>(null);

const current = computed(() => app.activeMode.mode);
const untilLabel = computed(() => app.activeMode.schedule?.ends_on ?? null);

function toggle() {
  open.value = !open.value;
}
function onDoc(e: MouseEvent) {
  if (root.value && !root.value.contains(e.target as Node)) open.value = false;
}
onMounted(() => document.addEventListener('click', onDoc));
onUnmounted(() => document.removeEventListener('click', onDoc));

async function select(id: string) {
  await app.activateMode(id, until.value || null);
  open.value = false;
}
</script>

<template>
  <div class="menu-wrap" ref="root">
    <button class="btn btn-secondary btn-sm mode-button" aria-haspopup="menu" :aria-expanded="open" @click="toggle">
      <span class="dot" :class="current?.id === 'crisis' ? 'red' : current?.id === 'loaded' ? 'warn' : 'green'" />
      <span class="hide-mobile">Режим:&nbsp;</span>
      <span class="mode-name">{{ current?.name ?? '—' }}</span>
      <span v-if="untilLabel" class="mono muted hide-mobile" style="font-size: 11px">до {{ untilLabel.slice(5) }}</span>
      <ChevronDown :size="14" :stroke-width="1.5" />
    </button>
    <div v-if="open" class="popover mode-popover" style="min-width: 260px; padding: 8px" role="menu">
      <div class="small muted" style="padding: 4px 8px 8px">Режим нагрузки</div>
      <button v-for="m in app.modes" :key="m.id" @click="select(m.id)">
        <Check :size="14" :stroke-width="1.5" :style="{ opacity: m.id === current?.id ? 1 : 0 }" />
        <div style="flex: 1">
          <div style="color: var(--text)">{{ m.name }}</div>
          <div class="small muted">{{ m.description }}</div>
        </div>
      </button>
      <div style="padding: 8px; border-top: 1px solid var(--line); margin-top: 6px">
        <label class="small muted" for="mode-until">Временно до даты (необязательно)</label>
        <div class="row" style="margin-top: 6px">
          <input id="mode-until" v-model="until" type="date" class="input input-sm" style="flex: 1" />
          <button v-if="until" class="btn btn-sm btn-ghost" @click="until = ''">Сброс</button>
        </div>
        <p class="small muted" style="margin-top: 6px">Выберите режим выше, чтобы применить. После даты вернётся предыдущий.</p>
      </div>
    </div>
  </div>
</template>
