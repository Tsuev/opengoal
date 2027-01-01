<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue';
import { Plus, Send, Trash2, Sparkles, Check, X } from 'lucide-vue-next';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import { useAppStore } from '../stores/app';
import { useTasksStore } from '../stores/tasks';
import { useRecurringStore } from '../stores/recurring';
import { useGoalsStore } from '../stores/goals';

const app = useAppStore();
const tasks = useTasksStore();
const recurring = useRecurringStore();
const goals = useGoalsStore();

const threads = ref<any[]>([]);
const activeThread = ref<string | null>(null);
const messages = ref<any[]>([]);
const usage = ref<any>(null);
const configured = ref(false);
const model = ref('');
const input = ref('');
const sending = ref(false);
const error = ref('');
const loading = ref(false);
const messagesEl = ref<HTMLElement | null>(null);

const examples = [
  'Завтра я занят, перенеси все необязательные задачи',
  'Я заболел, освободи следующие пять дней',
  'У меня есть два свободных часа, чем заняться?',
  'Составь план изучения Go на три месяца',
  'Добавь английский язык четыре раза в неделю по 40 минут',
  'Я выпал на две недели, помоги вернуться',
];

async function loadThreads() {
  try {
    const data = await api.get<any>('/api/ai/threads');
    threads.value = data.threads;
    usage.value = data.usage;
    configured.value = data.configured;
    model.value = data.model;
    if (!activeThread.value && threads.value.length) await openThread(threads.value[0].id);
  } catch (e: any) {
    error.value = e?.message ?? 'Не удалось загрузить диалоги';
  }
}

async function openThread(id: string) {
  activeThread.value = id;
  loading.value = true;
  try {
    const data = await api.get<any>(`/api/ai/threads/${id}/messages`);
    messages.value = data.messages;
    await scrollBottom();
  } finally {
    loading.value = false;
  }
}

async function newThread() {
  const t = await api.post<any>('/api/ai/threads', { title: 'Новый диалог' });
  threads.value.unshift(t);
  activeThread.value = t.id;
  messages.value = [];
}

async function removeThread(id: string) {
  await api.delete(`/api/ai/threads/${id}`);
  threads.value = threads.value.filter((t) => t.id !== id);
  if (activeThread.value === id) {
    activeThread.value = null;
    messages.value = [];
    if (threads.value.length) await openThread(threads.value[0].id);
  }
}

async function scrollBottom() {
  await nextTick();
  if (messagesEl.value) messagesEl.value.scrollTop = messagesEl.value.scrollHeight;
}

async function send(text?: string) {
  const content = (text ?? input.value).trim();
  if (!content || sending.value) return;
  sending.value = true;
  error.value = '';
  input.value = '';
  messages.value.push({ id: `local-${Date.now()}`, role: 'user', content, created_at: new Date().toISOString() });
  await scrollBottom();
  try {
    const res = await api.post<any>('/api/ai/chat', { threadId: activeThread.value, content });
    if (!activeThread.value) {
      activeThread.value = res.threadId;
      await loadThreads();
    }
    const data = await api.get<any>(`/api/ai/threads/${res.threadId}/messages`);
    messages.value = data.messages;
    const threadsData = await api.get<any>('/api/ai/threads');
    threads.value = threadsData.threads;
    usage.value = threadsData.usage;
    await scrollBottom();
  } catch (e: any) {
    error.value = e?.message ?? 'Не удалось отправить сообщение';
  } finally {
    sending.value = false;
  }
}

async function resolveProposal(proposal: any, confirm: boolean) {
  try {
    await api.post(`/api/ai/proposals/${proposal.id}/confirm`, { confirm });
    if (activeThread.value) await openThread(activeThread.value);
    await Promise.all([tasks.refresh(), recurring.refresh(), goals.refresh(), app.refreshToday()]);
  } catch (e: any) {
    error.value = e?.message ?? 'Не удалось обработать предложение';
  }
}

function actionLabel(a: any) {
  const map: Record<string, string> = {
    create_task: 'Создать задачу',
    update_task: 'Изменить задачу',
    delete_task: 'Удалить задачу',
    create_goal: 'Создать цель',
    create_recurring: 'Создать занятие',
    switch_mode: 'Переключить режим',
    defer_task: 'Отложить задачу',
    create_idea: 'Добавить идею',
    apply_auto_plan: 'Перепланировать',
    rescue_action: 'Изменить план',
    resolve_delayed_task: 'Разобрать откладываемую задачу',
  };
  const parts = [map[a.type] ?? a.type];
  if (a.title) parts.push(`«${a.title}»`);
  if (a.taskId) parts.push(`(задача ${String(a.taskId).slice(0, 8)})`);
  if (a.summary) parts.push(a.summary);
  if (a.until) parts.push(`до ${a.until}`);
  if (a.date) parts.push(`на ${a.date}`);
  return parts.join(' ');
}

onMounted(loadThreads);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>ИИ-помощник</h1>
        <p class="lede">Предложения изменений требуют подтверждения. Без DeepSeek всё остальное приложение работает как обычно.</p>
      </div>
      <div class="page-actions">
        <span v-if="usage" class="mono small muted">
          Токены сегодня {{ usage.todayTokens }} / {{ usage.limits.dailyTokens }} · месяц {{ usage.monthTokens }} / {{ usage.limits.monthlyTokens }}
        </span>
        <button class="btn btn-secondary" @click="newThread"><Plus :size="16" :stroke-width="1.5" /> Диалог</button>
      </div>
    </div>

    <div v-if="!configured" class="banner warn mb-16">
      <Sparkles :size="16" :stroke-width="1.5" style="margin-top: 2px" />
      <div class="flex-1">
        <div style="color: var(--text); font-weight: 500">DeepSeek не настроен</div>
        <p class="small secondary mt-4">Задайте DEEPSEEK_API_KEY в серверном .env. Планирование, цели, задачи и статистика полностью доступны без ИИ.</p>
      </div>
    </div>

    <div class="chat-layout">
      <aside class="card card-tight" style="padding: 8px">
        <div v-if="!threads.length" class="small muted" style="padding: 12px">Диалогов пока нет</div>
        <div v-for="t in threads" :key="t.id" class="row" style="gap: 2px">
          <button class="chat-thread" :class="{ active: activeThread === t.id }" @click="openThread(t.id)">
            <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">{{ t.title }}</span>
          </button>
          <button class="btn-icon danger" aria-label="Удалить диалог" @click="removeThread(t.id)"><Trash2 :size="13" :stroke-width="1.5" /></button>
        </div>
        <div v-if="model" class="small muted" style="padding: 10px; border-top: 1px solid var(--line); margin-top: 8px">
          Модель: <span class="mono">{{ model }}</span>
        </div>
      </aside>

      <section class="card">
        <div ref="messagesEl" class="chat-messages">
          <div v-if="!messages.length" class="stack">
            <div class="small muted">Например:</div>
            <div class="stack-sm">
              <button v-for="ex in examples" :key="ex" class="chat-thread" style="border: 1px solid var(--line)" @click="send(ex)">{{ ex }}</button>
            </div>
          </div>
          <template v-for="m in messages" :key="m.id">
            <div class="msg" :class="m.role === 'user' ? 'user' : 'assistant'">
              <div>{{ m.content }}</div>
              <div v-if="m.proposal" class="proposal">
                <div class="row-between">
                  <strong style="font-weight: 500">Предложение изменений</strong>
                  <span class="chip" :class="m.proposal.status === 'pending' ? 'chip-warn' : m.proposal.status === 'confirmed' ? 'chip-green' : ''">
                    {{ m.proposal.status === 'pending' ? 'Ждёт подтверждения' : m.proposal.status === 'confirmed' ? 'Применено' : 'Отклонено' }}
                  </span>
                </div>
                <p class="small secondary mt-4">{{ m.proposal.summary }}</p>
                <ul class="proposal-actions">
                  <li v-for="(a, i) in m.proposal.actions" :key="i">{{ actionLabel(a) }}</li>
                </ul>
                <div v-if="m.proposal.status === 'pending'" class="row mt-8">
                  <button class="btn btn-sm" @click="resolveProposal(m.proposal, true)"><Check :size="14" :stroke-width="1.5" /> Подтвердить</button>
                  <button class="btn btn-sm btn-secondary" @click="resolveProposal(m.proposal, false)"><X :size="14" :stroke-width="1.5" /> Отклонить</button>
                </div>
              </div>
              <div class="small muted mt-4" style="font-size: 11px">{{ fmtDateTime(m.created_at) }}</div>
            </div>
          </template>
          <div v-if="sending" class="msg assistant"><span class="spinner" style="display: inline-block; vertical-align: middle" /> Думаю…</div>
          <div v-if="loading" class="small muted">Загрузка сообщений…</div>
        </div>

        <div v-if="error" class="form-error mt-12">{{ error }}</div>
        <form class="row mt-16" @submit.prevent="send()">
          <input v-model="input" class="input flex-1" placeholder="Например: перенеси необязательные задачи на следующую неделю" maxlength="4000" aria-label="Сообщение" />
          <button class="btn" type="submit" :disabled="sending || !input.trim()"><Send :size="16" :stroke-width="1.5" /> Отправить</button>
        </form>
      </section>
    </div>
  </div>
</template>
