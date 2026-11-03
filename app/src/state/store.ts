import type { ReactiveController, ReactiveControllerHost } from "lit";

/** A tiny observable store: one immutable state object, replaced on every `set`. */
export class Store<T extends object> extends EventTarget {
  #state: T;

  constructor(initial: T) {
    super();
    this.#state = initial;
  }

  get value(): T {
    return this.#state;
  }

  set(patch: Partial<T> | ((state: T) => Partial<T>)): void {
    const next = typeof patch === "function" ? patch(this.#state) : patch;
    this.#state = { ...this.#state, ...next };
    this.dispatchEvent(new Event("change"));
  }

  subscribe(listener: (state: T) => void): () => void {
    const handler = () => listener(this.#state);
    this.addEventListener("change", handler);
    return () => this.removeEventListener("change", handler);
  }
}

/** Re-renders a Lit host whenever the store changes. */
export class StoreController<T extends object> implements ReactiveController {
  #host: ReactiveControllerHost;
  #store: Store<T>;
  #unsubscribe: (() => void) | null = null;

  constructor(host: ReactiveControllerHost, store: Store<T>) {
    this.#host = host;
    this.#store = store;
    host.addController(this);
  }

  get value(): T {
    return this.#store.value;
  }

  hostConnected(): void {
    this.#unsubscribe = this.#store.subscribe(() => this.#host.requestUpdate());
  }

  hostDisconnected(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
  }
}
