import { ref, watch, watch as observe, watchEffect, watchSyncEffect } from "vue";
import * as Vue from "vue";

export function useProfile(user) {
  const first = ref(user.first);
  const last = ref(user.last);
  const fullName = ref("");
  const initials = ref("");
  const state = { greeting: ref("") };
  const length = ref(0);

  observe([first, last], ([a, b]) => {
    fullName.value = `${a} ${b}`;
  });
  watchEffect(() => (initials.value = `${first.value[0]}${last.value[0]}`));
  Vue.watchPostEffect(function () {
    state.greeting.value = `Hello ${first.value}`;
    length.value = first.value.length;
  });
  watch(fullName, (name) => {
    localStorage.setItem("name", name);
  });
  watchSyncEffect(() => {
    length.value = fullName.value.length;
  });

  return { fullName, initials, state, length };
}
