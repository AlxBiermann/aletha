// The API the preload script exposes on `window.app`, as a type the renderer may import.
export interface AppApi {
  version(): Promise<string>;
}
