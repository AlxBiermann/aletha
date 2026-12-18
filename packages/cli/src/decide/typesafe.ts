import type { Provider } from "./systemone.ts";

export const typesafe: Provider = (_config, env) => {
  const key = env.TYPESAFE_API_KEY?.trim();
  if (!key || !/^[\x21-\x7e]+$/.test(key)) return undefined;
  return {
    url: "https://api.typesafe.ai/v1/systemone",
    headers: { Authorization: `Bearer ${key}` },
    acceptsModel: (name) => !name.includes(key),
  };
};
