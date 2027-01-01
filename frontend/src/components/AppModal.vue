<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { X } from 'lucide-vue-next';

const props = defineProps<{ title: string; subtitle?: string; wide?: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();
const dialog = ref<HTMLElement | null>(null);

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close');
  if (e.key === 'Tab' && dialog.value) {
    const focusable = dialog.value.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
}

onMounted(() => {
  document.addEventListener('keydown', onKey);
  const el = dialog.value?.querySelector<HTMLElement>('input, select, textarea, button');
  el?.focus();
});
onUnmounted(() => document.removeEventListener('keydown', onKey));
</script>

<template>
  <div class="modal-backdrop" @mousedown.self="emit('close')">
    <div class="modal" :class="{ wide }" role="dialog" aria-modal="true" :aria-label="title" ref="dialog">
      <div class="modal-head">
        <div>
          <h2>{{ title }}</h2>
          <p v-if="subtitle" class="modal-sub">{{ subtitle }}</p>
        </div>
        <button class="btn-icon" aria-label="Закрыть" @click="emit('close')"><X :size="18" :stroke-width="1.5" /></button>
      </div>
      <slot />
      <div v-if="$slots.actions" class="modal-actions">
        <slot name="actions" />
      </div>
    </div>
  </div>
</template>
