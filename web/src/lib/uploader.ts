import { ApiError, api } from "./api";
import type { UploadCompleteResponse, UploadSession } from "../types";

export const DEFAULT_CHUNK_SIZE = 8 * 1024 * 1024;
const MAX_CHUNK_RETRIES = 3;
const MAX_RATE_LIMIT_RETRIES = 6;
const MAX_RETRY_WAIT_MS = 65_000;
const DEFAULT_CONCURRENCY = 2;

export type UploadStatus =
  | "queued"
  | "initializing"
  | "uploading"
  | "completing"
  | "done"
  | "error"
  | "cancelled";

export type UploadTarget =
  | { kind: "drive"; destRelPath: string }
  | { kind: "share"; token: string; destRelPath: string };

export interface UploadTask {
  id: string;
  file: File;
  target: UploadTarget;
  status: UploadStatus;
  sessionId?: string;
  chunkSize: number;
  totalChunks: number;
  completedChunks: number;
  uploadedBytes: number;
  totalBytes: number;
  progress: number;
  resultPath?: string;
  error?: string;
}

export interface UploadFileOptions {
  file: File;
  target: UploadTarget;
  concurrency?: number;
  signal?: AbortSignal;
  onSession?: (session: UploadSession) => void;
  onProgress?: (update: {
    loaded: number;
    total: number;
    completedChunks: number;
    totalChunks: number;
    chunkSize: number;
  }) => void;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

function shouldRetryChunk(err: unknown): boolean {
  if (isAbortError(err)) return false;
  if (err instanceof ApiError) {
    if (err.status === 408 || err.status === 429) return true;
    if (err.status >= 500 && err.status !== 507) return true;
    return false;
  }
  return true;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function initSession(
  target: UploadTarget,
  file: File,
  signal?: AbortSignal,
): Promise<UploadSession> {
  const payload = {
    dest_rel_path: target.destRelPath,
    filename: file.name,
    total_size: file.size,
  };
  if (target.kind === "share") {
    return api.initShareUpload(target.token, payload, signal);
  }
  return api.initUpload(payload, signal);
}

async function putChunk(
  target: UploadTarget,
  sessionId: string,
  index: number,
  chunk: Blob,
  signal?: AbortSignal,
): Promise<void> {
  if (target.kind === "share") {
    await api.putShareUploadChunk(target.token, sessionId, index, chunk, signal);
  } else {
    await api.putUploadChunk(sessionId, index, chunk, signal);
  }
}

async function completeSession(
  target: UploadTarget,
  sessionId: string,
  signal?: AbortSignal,
): Promise<UploadCompleteResponse> {
  if (target.kind === "share") {
    return api.completeShareUpload(target.token, sessionId, signal);
  }
  return api.completeUpload(sessionId, signal);
}

async function abortSession(target: UploadTarget, sessionId: string): Promise<void> {
  if (target.kind === "share") {
    await api.abortShareUpload(target.token, sessionId);
  } else {
    await api.abortUpload(sessionId);
  }
}

async function retryOnRateLimit<T>(
  fn: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (
        isAbortError(err) ||
        !(err instanceof ApiError) ||
        err.status !== 429 ||
        attempt >= MAX_RATE_LIMIT_RETRIES
      ) {
        throw err;
      }
      const fallbackMs = Math.min(10_000, 1_000 * 2 ** attempt);
      const waitMs = Math.min(
        MAX_RETRY_WAIT_MS,
        Math.max(250, err.retryAfterMs ?? fallbackMs),
      );
      await sleep(waitMs, signal);
    }
  }
}

export async function uploadFileChunked(options: UploadFileOptions): Promise<UploadCompleteResponse> {
  const { file, target, signal, onSession, onProgress } = options;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? DEFAULT_CONCURRENCY, 4));

  const session = await retryOnRateLimit(() => initSession(target, file, signal), signal);
  onSession?.(session);

  const chunkSize = session.chunk_size > 0 ? session.chunk_size : DEFAULT_CHUNK_SIZE;
  const totalChunks =
    session.total_chunks >= 0
      ? session.total_chunks
      : file.size === 0
        ? 0
        : Math.ceil(file.size / chunkSize);

  const receivedSet = new Set(session.received_chunks ?? []);
  const pending: number[] = [];
  let completedBytes = 0;
  let completedChunks = 0;

  for (let i = 0; i < totalChunks; i += 1) {
    const start = i * chunkSize;
    const end = Math.min(file.size, start + chunkSize);
    if (receivedSet.has(i)) {
      completedBytes += end - start;
      completedChunks += 1;
    } else {
      pending.push(i);
    }
  }

  onProgress?.({
    loaded: completedBytes,
    total: file.size,
    completedChunks,
    totalChunks,
    chunkSize,
  });

  if (pending.length > 0) {
    let cursor = 0;
    let firstError: unknown = null;
    const workerAbort = new AbortController();

    const forwardAbort = () => workerAbort.abort();
    signal?.addEventListener("abort", forwardAbort, { once: true });

    const runWorker = async () => {
      while (firstError === null && !workerAbort.signal.aborted) {
        const idxPos = cursor;
        cursor += 1;
        if (idxPos >= pending.length) return;

        const chunkIndex = pending[idxPos];
        const start = chunkIndex * chunkSize;
        const end = Math.min(file.size, start + chunkSize);
        const blob = file.slice(start, end);

        let lastErr: unknown;
        for (let attempt = 0; attempt <= MAX_CHUNK_RETRIES; attempt += 1) {
          try {
            await putChunk(target, session.id, chunkIndex, blob, workerAbort.signal);
            lastErr = undefined;
            break;
          } catch (err) {
            lastErr = err;
            if (attempt >= MAX_CHUNK_RETRIES || !shouldRetryChunk(err)) {
              break;
            }
            const fallbackDelayMs = 500 * 2 ** attempt;
            const delayMs =
              err instanceof ApiError && err.status === 429 && err.retryAfterMs !== undefined
                ? Math.min(MAX_RETRY_WAIT_MS, Math.max(250, err.retryAfterMs))
                : fallbackDelayMs;
            try {
              await sleep(delayMs, workerAbort.signal);
            } catch (sleepErr) {
              lastErr = sleepErr;
              break;
            }
          }
        }

        if (lastErr !== undefined) {
          if (firstError === null) {
            firstError = lastErr;
            workerAbort.abort();
          }
          return;
        }

        completedBytes += end - start;
        completedChunks += 1;
        onProgress?.({
          loaded: completedBytes,
          total: file.size,
          completedChunks,
          totalChunks,
          chunkSize,
        });
      }
    };

    try {
      const workerCount = Math.min(concurrency, pending.length);
      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    } finally {
      signal?.removeEventListener("abort", forwardAbort);
    }

    if (firstError !== null) {
      void abortSession(target, session.id).catch(() => {});
      throw firstError;
    }
  }

  try {
    return await retryOnRateLimit(() => completeSession(target, session.id, signal), signal);
  } catch (err) {
    if (isAbortError(err)) {
      void abortSession(target, session.id).catch(() => {});
    }
    throw err;
  }
}

export type UploadQueueListener = (tasks: UploadTask[]) => void;

export interface UploadBatchSummary {
  succeeded: number;
  failed: number;
  cancelled: number;
  lastSucceededTask?: UploadTask;
  lastFailedTask?: UploadTask;
  lastError?: string;
}

export interface UploadQueueCallbacks {
  onFileComplete?: (task: UploadTask) => void;
  onFileError?: (task: UploadTask, error: string) => void;
  onBatchComplete?: (summary: UploadBatchSummary) => void;
  onChange?: UploadQueueListener;
}

export class UploadQueue {
  private tasks: UploadTask[] = [];
  private controllers = new Map<string, AbortController>();
  private running = false;
  private counter = 0;
  private callbacks: UploadQueueCallbacks;

  constructor(callbacks: UploadQueueCallbacks = {}) {
    this.callbacks = callbacks;
  }

  getTasks(): UploadTask[] {
    return this.tasks.map((task) => ({ ...task }));
  }

  enqueue(files: File[] | FileList, target: UploadTarget): UploadTask[] {
    const added: UploadTask[] = [];
    for (const file of Array.from(files)) {
      this.counter += 1;
      const task: UploadTask = {
        id: `upl-${Date.now()}-${this.counter}`,
        file,
        target,
        status: "queued",
        chunkSize: DEFAULT_CHUNK_SIZE,
        totalChunks: file.size === 0 ? 0 : Math.ceil(file.size / DEFAULT_CHUNK_SIZE),
        completedChunks: 0,
        uploadedBytes: 0,
        totalBytes: file.size,
        progress: 0,
      };
      this.tasks.push(task);
      added.push(task);
    }
    this.emit();
    void this.drain();
    return added;
  }

  cancel(taskId: string) {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) return;

    if (task.status === "queued") {
      task.status = "cancelled";
      this.emit();
      return;
    }

    const controller = this.controllers.get(taskId);
    if (controller) {
      controller.abort();
      this.controllers.delete(taskId);
    }

    if (task.status !== "done" && task.status !== "error") {
      task.status = "cancelled";
      this.emit();
    }
  }

  cancelAll() {
    for (const task of this.tasks) {
      if (
        task.status === "queued" ||
        task.status === "initializing" ||
        task.status === "uploading" ||
        task.status === "completing"
      ) {
        this.cancel(task.id);
      }
    }
  }

  reset() {
    for (const controller of this.controllers.values()) {
      controller.abort();
    }
    this.controllers.clear();
    this.tasks = [];
    this.callbacks = {};
  }

  retry(taskId: string) {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task || (task.status !== "error" && task.status !== "cancelled")) return;
    task.status = "queued";
    task.error = undefined;
    task.sessionId = undefined;
    task.completedChunks = 0;
    task.uploadedBytes = 0;
    task.progress = 0;
    this.emit();
    void this.drain();
  }

  clearCompleted() {
    this.tasks = this.tasks.filter(
      (task) => task.status !== "done" && task.status !== "cancelled" && task.status !== "error",
    );
    this.emit();
  }

  private emit() {
    this.callbacks.onChange?.(this.getTasks());
  }

  private async drain() {
    if (this.running) return;
    this.running = true;
    const summary: UploadBatchSummary = {
      succeeded: 0,
      failed: 0,
      cancelled: 0,
    };
    try {
      while (true) {
        const next = this.tasks.find((t) => t.status === "queued");
        if (!next) break;
        const outcome = await this.processTask(next);
        if (outcome === "done") {
          summary.succeeded += 1;
          summary.lastSucceededTask = { ...next };
        } else if (outcome === "error") {
          summary.failed += 1;
          summary.lastFailedTask = { ...next };
          summary.lastError = next.error;
        } else if (outcome === "cancelled") {
          summary.cancelled += 1;
        }
      }
    } finally {
      this.running = false;
      if (summary.succeeded > 0 || summary.failed > 0) {
        this.callbacks.onBatchComplete?.(summary);
      }
    }
  }

  private async processTask(task: UploadTask): Promise<"done" | "error" | "cancelled"> {
    const controller = new AbortController();
    this.controllers.set(task.id, controller);
    const isCurrent = () => this.controllers.get(task.id) === controller;

    task.status = "initializing";
    task.error = undefined;
    this.emit();

    try {
      const result = await uploadFileChunked({
        file: task.file,
        target: task.target,
        signal: controller.signal,
        onSession: (session) => {
          if (!isCurrent()) return;
          task.sessionId = session.id;
          task.chunkSize = session.chunk_size > 0 ? session.chunk_size : DEFAULT_CHUNK_SIZE;
          task.totalChunks = session.total_chunks;
          task.status = session.total_chunks === 0 ? "completing" : "uploading";
          this.emit();
        },
        onProgress: ({ loaded, total, completedChunks, totalChunks, chunkSize }) => {
          if (!isCurrent()) return;
          task.chunkSize = chunkSize;
          task.uploadedBytes = loaded;
          task.totalBytes = total;
          task.completedChunks = completedChunks;
          task.totalChunks = totalChunks;
          task.progress = total === 0 ? 100 : Math.min(100, Math.round((loaded / total) * 100));
          if (completedChunks >= totalChunks && totalChunks > 0) {
            task.status = "completing";
          }
          this.emit();
        },
      });

      if (!isCurrent()) return "cancelled";
      task.status = "done";
      task.uploadedBytes = task.totalBytes;
      task.progress = 100;
      task.resultPath = result.path;
      this.emit();
      this.callbacks.onFileComplete?.({ ...task });
      return "done";
    } catch (err) {
      if (!isCurrent()) return "cancelled";
      if (isAbortError(err) || controller.signal.aborted) {
        task.status = "cancelled";
        this.emit();
        return "cancelled";
      }
      const message = err instanceof Error ? err.message : "Gagal mengunggah file";
      task.status = "error";
      task.error = message;
      this.emit();
      this.callbacks.onFileError?.({ ...task }, message);
      return "error";
    } finally {
      if (isCurrent()) {
        this.controllers.delete(task.id);
      }
    }
  }
}
