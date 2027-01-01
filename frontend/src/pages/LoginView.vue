<script setup lang="ts">
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '../stores/auth';

const auth = useAuthStore();
const router = useRouter();
const route = useRoute();
const username = ref('');
const password = ref('');
const error = ref('');
const loading = ref(false);

async function submit() {
  if (!username.value || !password.value) {
    error.value = 'Введите логин и пароль';
    return;
  }
  loading.value = true;
  error.value = '';
  try {
    const device = /iPhone|Android/i.test(navigator.userAgent) ? 'Телефон' : 'Браузер';
    await auth.login(username.value.trim(), password.value, device);
    const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '/today';
    router.replace(redirect);
  } catch (e: any) {
    error.value = e?.message ?? 'Не удалось войти';
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="login-page">
    <form class="login-card" @submit.prevent="submit">
      <div class="login-brand">
        <svg class="brand-mark" viewBox="0 0 64 64" aria-hidden="true">
          <rect width="64" height="64" rx="15" fill="#19191b" stroke="rgba(255,255,255,.12)" />
          <path d="M43.5 20.5a18 18 0 1 0 2.4 15.2" fill="none" stroke="#4cc38a" stroke-width="5" stroke-linecap="round" />
          <circle cx="32" cy="32" r="3.4" fill="#ededee" />
        </svg>
        OpenGoal
      </div>
      <div class="stack">
        <div class="field">
          <label for="login-user">Логин</label>
          <input id="login-user" v-model="username" class="input" autocomplete="username" autofocus />
        </div>
        <div class="field">
          <label for="login-pass">Пароль</label>
          <input id="login-pass" v-model="password" type="password" class="input" autocomplete="current-password" />
        </div>
        <div v-if="error" class="form-error">{{ error }}</div>
        <button class="btn w-full" type="submit" :disabled="loading">
          {{ loading ? 'Вход…' : 'Войти' }}
        </button>
        <p class="form-hint">Одно личное приложение. Регистрации нет, сессия сохраняется на этом устройстве.</p>
      </div>
    </form>
  </div>
</template>
