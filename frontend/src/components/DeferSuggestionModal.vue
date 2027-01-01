<script setup lang="ts">
import { ref, computed } from 'vue';
import AppModal from './AppModal.vue';
import { useTasksStore } from '../stores/tasks';

const props = defineProps<{ suggestion: any }>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'changed'): void }>();
const tasks = useTasksStore();
const task = computed(() => tasks.byId.get(props.suggestion.taskId));
const mode = ref<'options' | 'subtasks'>('options');
const subtaskText = ref('');
const busy = ref(false);

async function reduceScope() {
  if (!task.value) return;
  busy.value = true;
  await tasks.update(task.value.id, { estimatedMinutes: Math.max(5, Math.round(task.value.estimated_minutes / 2)) });
  busy.value = false;
  emit('changed');
  emit('close');
}

async function changePriority() {
  if (!task.value) return;
  busy.value = true;
  await tasks.update(task.value.id, { priority: 'p1' });
  busy.value = false;
  emit('changed');
  emit('close');
}

async function snooze() {
  if (!task.value) return;
  busy.value = true;
  await tasks.update(task.value.id, { status: 'scheduled', plannedDate: null, deferUntil: null });
  busy.value = false;
  emit('changed');
  emit('close');
}

async function drop() {
  if (!task.value) return;
  busy.value = true;
  await tasks.remove(task.value.id);
  busy.value = false;
  emit('changed');
  emit('close');
}

async function createSubtasks() {
  if (!task.value) return;
  const titles = subtaskText.value
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!titles.length) return;
  busy.value = true;
  for (const title of titles) {
    await tasks.create({
      title,
      parentId: task.value.id,
      goalId: task.value.goal_id,
      category: task.value.category,
      priority: task.value.priority,
      status: 'queued',
      estimatedMinutes: Math.max(5, Math.round(task.value.estimated_minutes / titles.length)),
    });
  }
  await tasks.update(task.value.id, { status: 'cancelled' });
  busy.value = false;
  emit('changed');
  emit('close');
}
</script>

<template>
  <AppModal title="Задача откладывается часто" :subtitle="task ? `«${task.title}» — ${suggestion.deferCount} переноса подряд` : ''" @close="emit('close')">
    <div v-if="mode === 'options'" class="stack">
      <p class="secondary small">Выберите, что сделать с задачей, чтобы она перестала собирать переносы.</p>
      <div class="stack-sm">
        <button class="btn btn-secondary w-full" style="justify-content: flex-start" :disabled="busy" @click="mode = 'subtasks'">Разбить на подзадачи</button>
        <button class="btn btn-secondary w-full" style="justify-content: flex-start" :disabled="busy" @click="reduceScope">Уменьшить объём вдвое</button>
        <button class="btn btn-secondary w-full" style="justify-content: flex-start" :disabled="busy" @click="changePriority">Повысить приоритет до P1</button>
        <button class="btn btn-secondary w-full" style="justify-content: flex-start" :disabled="busy" @click="snooze">Убрать из активного плана</button>
        <button class="btn btn-danger w-full" style="justify-content: flex-start" :disabled="busy" @click="drop">Отказаться от задачи</button>
      </div>
    </div>
    <div v-else class="stack">
      <div class="field">
        <label for="subtask-lines">Подзадачи — по одной в строке</label>
        <textarea id="subtask-lines" v-model="subtaskText" class="textarea" placeholder="Первая подзадача&#10;Вторая подзадача" />
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" @click="mode = 'options'">Назад</button>
        <button class="btn" :disabled="busy || !subtaskText.trim()" @click="createSubtasks">Создать и закрыть исходную</button>
      </div>
    </div>
  </AppModal>
</template>
