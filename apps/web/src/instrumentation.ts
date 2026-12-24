const GLOBAL_KEY = "__compassEvalopsCoordinatorTimer";

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.NODE_ENV === "test") return;
    const g = globalThis as Record<string, unknown>;
    if (g[GLOBAL_KEY]) return;

    const { runCoordinatorTick } = await import("./server/modules/evalops/execution/coordinator");
    const timer = setInterval(() => {
      void runCoordinatorTick();
    }, 4000);
    timer.unref();
    g[GLOBAL_KEY] = timer;
  }
}
