<script setup>
import { computed, ref, watch } from "vue";
import TodoList from "./TodoList.vue";

const count = ref(0);
const label = computed(() => `Count: ${count.value}`);

const DARK_MODE_KEY = "dark-mode";
const dark = ref(localStorage.getItem(DARK_MODE_KEY) === "on");
watch(
  dark,
  (enabled) => {
    document.documentElement.classList.toggle("dark", enabled);
    localStorage.setItem(DARK_MODE_KEY, enabled ? "on" : "off");
  },
  { immediate: true },
);
</script>

<template>
  <main>
    <h1>Aletha reference app</h1>
    <button type="button" @click="count++">{{ label }}</button>
    <TodoList />
    <label><input v-model="dark" type="checkbox" /> Dark mode</label>
  </main>
</template>
