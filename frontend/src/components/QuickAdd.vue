<script setup lang="ts">
import { ref } from 'vue';
import { Plus } from 'lucide-vue-next';
import { useTasksStore } from '../stores/tasks';

defineProps<{ placeholder?: string }>();
const emit = defineEmits<{ (e: 'added'): void }>();
const store = useTasksStore();
const text = ref('');
const busy = ref(false);
const error = ref('');

async function submit() {
  if (!text.value.trim() || busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    await store.quickAdd(text.value.trim());
    text.value = '';
    emit('added');
  } catch (e: any) {
    error.value = e?.message ?? 'Не удалось добавить задачу';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div>
    <form class="row" @submit.prevent="submit">
      <input
        v-model="text"
        class="input flex-1"
        :placeholder="placeholder ?? 'Быстро добавить: название !p1 @категория ~30м завтра'"
        maxlength="500"
        aria-label="Быстрое создание задачи"
      />
      <button class="btn btn-secondary" type="submit" :disabled="busy || !text.trim()">
        <Plus :size="16" :stroke-width="1.5" />
        Добавить
      </button>
    </form>
    <p v-if="error" class="form-hint" style="color: #f3b4b7; margin-top: 6px">{{ error }}</p>
  </div>
</template>
