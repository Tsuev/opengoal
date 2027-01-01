<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { Lightbulb, Plus, Trash2, ArrowRight } from 'lucide-vue-next';
import { useIdeasStore, type Idea } from '../stores/ideas';
import { useTasksStore } from '../stores/tasks';
import EmptyState from '../components/EmptyState.vue';
import AppModal from '../components/AppModal.vue';
import { fmtDate } from '../lib/format';

const store = useIdeasStore();
const tasks = useTasksStore();
const form = reactive({ title: '', description: '', category: '' });
const editing = ref<Idea | null>(null);
const editForm = reactive({ title: '', description: '', category: '' });
const busy = ref(false);

onMounted(() => void store.load(true));

async function create() {
  if (!form.title.trim()) return;
  busy.value = true;
  try {
    await store.create({ title: form.title.trim(), description: form.description, category: form.category });
    form.title = '';
    form.description = '';
    form.category = '';
  } finally {
    busy.value = false;
  }
}

function openEdit(idea: Idea) {
  editing.value = idea;
  editForm.title = idea.title;
  editForm.description = idea.description;
  editForm.category = idea.category;
}

async function saveEdit() {
  if (!editing.value) return;
  await store.update(editing.value.id, { ...editForm });
  editing.value = null;
}

async function convert(idea: Idea) {
  await store.convert(idea.id, 'inbox');
  await tasks.refresh();
}

async function remove(idea: Idea) {
  if (!confirm(`Удалить идею «${idea.title}»?`)) return;
  await store.remove(idea.id);
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Банк идей</h1>
        <p class="lede">Идеи без срока выполнения. Когда придёт время — превратите идею в задачу.</p>
      </div>
    </div>

    <div class="stack">
      <form class="card" @submit.prevent="create">
        <div class="form-grid">
          <div class="field full">
            <label for="idea-title">Новая идея</label>
            <input id="idea-title" v-model="form.title" class="input" placeholder="Что можно сделать" maxlength="300" />
          </div>
          <div class="field">
            <label for="idea-cat">Категория</label>
            <input id="idea-cat" v-model="form.category" class="input" placeholder="OpenDeploy, контент…" />
          </div>
          <div class="field">
            <label for="idea-desc">Описание</label>
            <input id="idea-desc" v-model="form.description" class="input" />
          </div>
        </div>
        <div class="row mt-12" style="justify-content: flex-end">
          <button class="btn" type="submit" :disabled="busy || !form.title.trim()"><Plus :size="16" :stroke-width="1.5" /> Добавить идею</button>
        </div>
      </form>

      <div v-if="store.ideas.length" class="grid grid-2">
        <article v-for="idea in store.ideas" :key="idea.id" class="card">
          <div class="row-between" style="align-items: flex-start">
            <div style="min-width: 0">
              <h2>{{ idea.title }}</h2>
              <div class="card-sub mt-4">{{ idea.category || 'Без категории' }} · {{ fmtDate(idea.created_at) }}</div>
            </div>
            <span v-if="idea.converted_task_id" class="chip chip-green">В задаче</span>
          </div>
          <p v-if="idea.description" class="small secondary mt-8">{{ idea.description }}</p>
          <div class="row mt-16 wrap" style="gap: 4px">
            <button v-if="!idea.converted_task_id" class="btn btn-sm btn-secondary" @click="convert(idea)"><ArrowRight :size="14" :stroke-width="1.5" /> В задачу</button>
            <button class="btn btn-sm btn-ghost" @click="openEdit(idea)">Изменить</button>
            <button class="btn btn-sm btn-ghost" style="color: #f3b4b7" @click="remove(idea)"><Trash2 :size="14" :stroke-width="1.5" /> Удалить</button>
          </div>
        </article>
      </div>
      <EmptyState v-else title="Идей пока нет" text="Записывайте сюда всё, что не хочется планировать прямо сейчас." :icon="Lightbulb" />
    </div>

    <AppModal v-if="editing" title="Редактировать идею" @close="editing = null">
      <form class="stack" @submit.prevent="saveEdit">
        <div class="field"><label for="ei-title">Название</label><input id="ei-title" v-model="editForm.title" class="input" /></div>
        <div class="field"><label for="ei-cat">Категория</label><input id="ei-cat" v-model="editForm.category" class="input" /></div>
        <div class="field"><label for="ei-desc">Описание</label><textarea id="ei-desc" v-model="editForm.description" class="textarea" /></div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" @click="editing = null">Отмена</button>
          <button type="submit" class="btn">Сохранить</button>
        </div>
      </form>
    </AppModal>
  </div>
</template>
