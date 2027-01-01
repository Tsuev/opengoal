import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api, apiGet, setCsrfToken } from '../lib/api';

export const useAuthStore = defineStore('auth', () => {
  const authenticated = ref(false);
  const username = ref('');
  const checked = ref(false);
  const loading = ref(false);

  async function check() {
    try {
      const data = await apiGet<{ authenticated: boolean; username?: string; csrfToken?: string }>('/api/auth/me', { cache: false });
      authenticated.value = data.authenticated;
      username.value = data.username ?? '';
      if (data.csrfToken) setCsrfToken(data.csrfToken);
    } catch {
      authenticated.value = false;
    } finally {
      checked.value = true;
    }
  }

  async function login(user: string, password: string, device = '') {
    loading.value = true;
    try {
      const data = await api.post<{ authenticated: boolean; username: string; csrfToken: string }>('/api/auth/login', {
        username: user,
        password,
        device,
      });
      authenticated.value = true;
      username.value = data.username;
      setCsrfToken(data.csrfToken);
    } finally {
      loading.value = false;
    }
  }

  async function logout() {
    try {
      await api.post('/api/auth/logout', {});
    } catch {
      /* ignore */
    }
    authenticated.value = false;
    username.value = '';
    setCsrfToken('');
  }

  function forceLogout() {
    authenticated.value = false;
  }

  return { authenticated, username, checked, loading, check, login, logout, forceLogout };
});
