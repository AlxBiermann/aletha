export function useCart(items: Ref<number[]>) {
  const total = ref(0);

  watch(items, (list: number[]) => {
    total.value = list.reduce((sum, price) => sum + price, 0);
  });
  watchEffect(() => {
    document.title = `${String(total.value)} in the cart`;
  });

  return { total };
}
