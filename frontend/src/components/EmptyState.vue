<script setup lang="ts">
import type { Component } from 'vue';

defineProps<{ title: string; text?: string; icon?: Component }>();
</script>

<template>
  <div class="empty">
    <component :is="icon" v-if="icon" :size="24" :stroke-width="1.5" style="color: var(--text-3)" />
    <h3>{{ title }}</h3>
    <p v-if="text">{{ text }}</p>
    <slot />
  </div>
</template>
