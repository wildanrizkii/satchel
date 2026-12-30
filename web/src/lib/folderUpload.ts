import { ApiError } from "./api";

export interface RelativeUploadFile {
  file: File;
  relDir: string;
}

export interface DroppedTree {
  files: RelativeUploadFile[];
  dirs: string[];
}

function joinDir(base: string, sub: string): string {
  const b = base.replace(/^\/+|\/+$/g, "");
  const s = sub.replace(/^\/+|\/+$/g, "");
  if (!b) return s;
  if (!s) return b;
  return `${b}/${s}`;
}

export function extractInputFolderFiles(files: FileList | File[]): RelativeUploadFile[] {
  const result: RelativeUploadFile[] = [];
  for (const file of Array.from(files)) {
    const rawRel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || "";
    const normalized = rawRel.replace(/\\/g, "/").replace(/^\/+/, "");
    const slash = normalized.lastIndexOf("/");
    const relDir = slash > 0 ? normalized.slice(0, slash) : "";
    result.push({ file, relDir });
  }
  return result;
}

export interface WebkitEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (cb: (f: File) => void, err?: (e: unknown) => void) => void;
  createReader?: () => {
    readEntries: (cb: (entries: WebkitEntry[]) => void, err?: (e: unknown) => void) => void;
  };
}

function readAllEntries(reader: NonNullable<WebkitEntry["createReader"]> extends () => infer R ? R : never): Promise<WebkitEntry[]> {
  return new Promise((resolve, reject) => {
    const collected: WebkitEntry[] = [];
    const readBatch = () => {
      reader.readEntries((batch) => {
        if (batch.length === 0) {
          resolve(collected);
        } else {
          collected.push(...batch);
          readBatch();
        }
      }, reject);
    };
    readBatch();
  });
}

export function readFileEntry(entry: WebkitEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    if (!entry.file) {
      reject(new Error(`Tidak dapat membaca file ${entry.name}`));
      return;
    }
    entry.file(resolve, reject);
  });
}

async function traverseEntry(entry: WebkitEntry, prefix: string, out: DroppedTree) {
  if (entry.isFile) {
    const file = await readFileEntry(entry);
    out.files.push({ file, relDir: prefix });
    return;
  }
  if (entry.isDirectory) {
    const nextDir = prefix ? `${prefix}/${entry.name}` : entry.name;
    out.dirs.push(nextDir);
    if (entry.createReader) {
      const reader = entry.createReader();
      const children = await readAllEntries(reader);
      for (const child of children) {
        await traverseEntry(child, nextDir, out);
      }
    }
  }
}

export function getDroppedWebkitEntries(dataTransfer: DataTransfer): WebkitEntry[] {
  const items = Array.from(dataTransfer.items ?? []);
  return items
    .map(
      (item) =>
        (
          item as DataTransferItem & {
            webkitGetAsEntry?: () => unknown;
          }
        ).webkitGetAsEntry?.() as WebkitEntry | null | undefined,
    )
    .filter((entry): entry is WebkitEntry => Boolean(entry));
}

export async function readDroppedWebkitEntries(entries: WebkitEntry[]): Promise<DroppedTree> {
  const out: DroppedTree = { files: [], dirs: [] };
  for (const entry of entries) {
    await traverseEntry(entry, "", out);
  }
  return out;
}

export async function extractDroppedTree(dataTransfer: DataTransfer): Promise<DroppedTree> {
  const webkitEntries = getDroppedWebkitEntries(dataTransfer);
  if (webkitEntries.length > 0) {
    return readDroppedWebkitEntries(webkitEntries);
  }

  return {
    files: Array.from(dataTransfer.files ?? []).map((file) => ({ file, relDir: "" })),
    dirs: [],
  };
}

export async function extractDroppedItems(dataTransfer: DataTransfer): Promise<RelativeUploadFile[]> {
  const tree = await extractDroppedTree(dataTransfer);
  return tree.files;
}

export async function createFoldersAndEnqueue(
  items: RelativeUploadFile[],
  baseDestDir: string,
  mkdir: (parentPath: string, name: string) => Promise<unknown>,
  enqueue: (files: File[], destRelPath: string) => void,
  extraDirs: string[] = [],
) {
  const uniqueDirs = new Set<string>();
  const addDirPath = (rawDir: string) => {
    const parts = rawDir.split("/").filter(Boolean);
    let acc = "";
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      uniqueDirs.add(acc);
    }
  };
  for (const dir of extraDirs) {
    if (dir) addDirPath(dir);
  }
  for (const item of items) {
    if (item.relDir) addDirPath(item.relDir);
  }

  const sortedDirs = [...uniqueDirs].sort((a, b) => a.split("/").length - b.split("/").length);
  for (const rel of sortedDirs) {
    const slash = rel.lastIndexOf("/");
    const parentSub = slash === -1 ? "" : rel.slice(0, slash);
    const name = slash === -1 ? rel : rel.slice(slash + 1);
    const parentPath = joinDir(baseDestDir, parentSub);
    try {
      await mkdir(parentPath, name);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        continue;
      }
      throw err;
    }
  }

  const grouped = new Map<string, File[]>();
  for (const item of items) {
    const dest = joinDir(baseDestDir, item.relDir);
    const bucket = grouped.get(dest);
    if (bucket) bucket.push(item.file);
    else grouped.set(dest, [item.file]);
  }
  for (const [dest, files] of grouped.entries()) {
    enqueue(files, dest);
  }
}
