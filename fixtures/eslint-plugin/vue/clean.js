import { watch as watchFile } from "node:fs";
import { computed, ref, watch } from "vue";

export function useProfile(user, api) {
  const first = ref(user.first);
  const last = ref(user.last);
  const fullName = computed(() => `${first.value} ${last.value}`);
  const nickname = computed({
    get: () => user.nickname ?? first.value,
    set: (value) => api.rename(value),
  });
  const saved = ref(false);
  const history = ref([]);
  const growth = ref(0);

  watch(fullName, async (name) => {
    saved.value = false;
    await api.save({ name });
    saved.value = true;
  });
  watch(first, (value) => {
    localStorage.setItem("first", value);
  });
  watchFile("profile.json", () => {
    saved.value = false;
  });
  watch(fullName, (name) => {
    history.value = [...history.value, name];
  });
  watch(fullName, (name, old) => {
    growth.value = name.length - (old?.length ?? 0);
  });

  return { fullName, nickname, saved, history, growth };
}
