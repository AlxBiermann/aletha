<script setup>
import { ref } from "vue";

const todos = ref([]);
const text = ref("");
const empty = ref(false);

function add() {
  const todo = text.value.trim();
  empty.value = todo === "";
  if (empty.value) return;
  todos.value.push(todo);
  text.value = "";
}
</script>

<template>
  <section aria-label="Todos">
    <h2>Todos</h2>
    <form @submit.prevent="add">
      <label for="new-todo">New todo</label>
      <input id="new-todo" v-model="text" />
      <button type="submit">Add</button>
    </form>
    <p v-if="empty" role="alert">Enter a todo first</p>
    <ul>
      <li v-for="(todo, index) in todos" :key="index">{{ todo }}</li>
    </ul>
  </section>
</template>
