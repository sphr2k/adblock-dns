export interface WorkerEnv extends Env {
  /** Query analytics. Without the binding, the Worker stores no queries. */
  DB?: D1Database;
}
