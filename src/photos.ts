/**
 * 照片来源：内置示例照片 + 本机相册文件夹。
 *
 * OTools 宿主里用 SDK 的目录选择 / 宿主文件读取能力拿到本机文件；
 * 纯浏览器（npm run dev 预览）里退化为 <input webkitdirectory>，
 * 这样两种环境都能验证「打开文件夹 → 读取文件夹里的照片」。
 */
import { getOtoolsApi } from 'otools-plugin-sdk/runtime';
import { pickDirectory } from 'otools-plugin-sdk';

export interface PhotoSource {
  id: string;
  url: string;
  name: string;
}

export interface FolderResult {
  photos: PhotoSource[];
  label: string;
  skipped: number;
  source: 'host' | 'browser';
}

const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'];
const MAX_PHOTOS = 60;
const MAX_FILE_BYTES = 12 * 1024 * 1024;
const SKIP_DIRS = new Set(['node_modules', '__MACOSX', '.git', 'Thumbs.db']);

export const SAMPLE_PHOTOS: PhotoSource[] = [
  './photos/top.jpg',
  ...Array.from({ length: 31 }, (_, i) => `./photos/${i + 1}.jpg`),
].map((url, index) => ({ id: `sample-${index}`, url, name: url.split('/').pop() || `photo-${index}` }));

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

function isImageName(name: string): boolean {
  return IMAGE_EXTENSIONS.includes(extensionOf(name));
}

function guessMime(name: string): string {
  const ext = extensionOf(name);
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'bmp') return 'image/bmp';
  if (ext === 'avif') return 'image/avif';
  return 'application/octet-stream';
}

function toDataUrl(mime: string, base64: string): string | null {
  const raw = String(base64 || '').trim();
  if (!raw) return null;
  if (raw.startsWith('data:')) return raw;
  const normalizedMime = mime.startsWith('image/') ? mime : 'image/jpeg';
  return `data:${normalizedMime};base64,${raw}`;
}

interface HostEntry {
  name: string;
  path: string;
  kind?: string;
  size?: number;
  mime?: string;
}

interface HostFile extends HostEntry {
  dataBase64: string;
}

type HostApi = {
  dialog?: { open?: (options: { directory: boolean; multiple: boolean; title?: string }) => Promise<unknown> };
  listHostDir?: (path: string) => Promise<HostEntry[]>;
  readHostFile?: (path: string) => Promise<HostFile>;
  joinHostPath?: (...parts: string[]) => string | Promise<string>;
};

function normalizePath(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (value && typeof value === 'object' && 'path' in value) {
    const path = (value as { path?: unknown }).path;
    return typeof path === 'string' && path.trim() ? path.trim() : null;
  }
  return null;
}

async function pickHostFolder(): Promise<string | null> {
  const api = getOtoolsApi() as HostApi | undefined;
  if (api?.dialog?.open) {
    try {
      const picked = await api.dialog.open({ directory: true, multiple: false, title: '选择相册文件夹' });
      return normalizePath(picked);
    } catch {
      // 继续走 SDK 兜底
    }
  }
  try {
    return normalizePath(await pickDirectory({ title: '选择相册文件夹' }));
  } catch {
    return null;
  }
}

async function joinPath(api: HostApi | undefined, dir: string, name: string): Promise<string> {
  if (api?.joinHostPath) {
    try {
      const joined = await api.joinHostPath(dir, name);
      if (joined) return joined;
    } catch {
      // 用分隔符拼接兜底
    }
  }
  return `${dir.replace(/[\\/]+$/, '')}/${name}`;
}

async function collectHostImages(
  api: HostApi | undefined,
  dir: string,
  depth: number,
  output: HostEntry[],
): Promise<void> {
  if (output.length >= MAX_PHOTOS || depth < 0) return;
  const list = api?.listHostDir;
  if (!list) throw new Error('宿主未提供目录读取能力');
  let entries: HostEntry[] = [];
  entries = await list(dir);
  const sorted = [...entries].sort((a, b) =>
    (a.name || '').localeCompare(b.name || '', undefined, { numeric: true }),
  );
  for (const entry of sorted) {
    if (output.length >= MAX_PHOTOS) return;
    const name = entry.name || '';
    if (!name || name.startsWith('.')) continue;
    const kind = String(entry.kind || '').toLowerCase();
    if (kind === 'dir' || kind === 'directory' || kind === 'folder') {
      if (!SKIP_DIRS.has(name)) await collectHostImages(api, await joinPath(api, dir, name), depth - 1, output);
      continue;
    }
    const mime = String(entry.mime || '');
    if ((mime && mime.startsWith('image/')) || isImageName(name)) {
      if (typeof entry.size === 'number' && entry.size > MAX_FILE_BYTES) continue;
      output.push(entry);
    }
  }
}

async function readHostFolder(
  onProgress?: (done: number, total: number) => void,
): Promise<FolderResult | null> {
  const hostPath = await pickHostFolder();
  if (!hostPath) return null;
  const api = getOtoolsApi() as HostApi | undefined;
  const read = api?.readHostFile;
  if (!read) throw new Error('宿主未提供文件读取能力，请升级 OTools');

  const entries: HostEntry[] = [];
  await collectHostImages(api, hostPath, 2, entries);
  const photos: PhotoSource[] = [];
  let skipped = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    try {
      const file = await read(entry.path);
      const url = toDataUrl(file.mime || guessMime(entry.name), file.dataBase64);
      if (url) photos.push({ id: `host-${i}-${entry.path}`, url, name: entry.name });
      else skipped += 1;
    } catch {
      skipped += 1;
    }
    onProgress?.(i + 1, entries.length);
  }
  const label = hostPath.split(/[\\/]/).filter(Boolean).pop() || hostPath;
  return { photos, label, skipped, source: 'host' };
}

function pickBrowserFolder(): Promise<File[]> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.setAttribute('webkitdirectory', '');
    input.setAttribute('directory', '');
    input.style.display = 'none';
    document.body.appendChild(input);
    const cleanup = () => input.remove();
    input.onchange = () => {
      const files = Array.from(input.files || []).filter((file) =>
        isImageName(file.name) && file.size <= MAX_FILE_BYTES,
      );
      cleanup();
      resolve(files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).slice(0, MAX_PHOTOS));
    };
    input.onerror = () => { cleanup(); reject(new Error('folder picker failed')); };
    input.click();
  });
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function readBrowserFolder(
  onProgress?: (done: number, total: number) => void,
): Promise<FolderResult | null> {
  const files = await pickBrowserFolder();
  if (!files.length) return null;
  const photos: PhotoSource[] = [];
  let skipped = 0;
  for (let i = 0; i < files.length; i += 1) {
    try {
      photos.push({ id: `browser-${i}-${files[i].name}`, url: await readAsDataUrl(files[i]), name: files[i].name });
    } catch {
      skipped += 1;
    }
    onProgress?.(i + 1, files.length);
  }
  return { photos, label: files[0].webkitRelativePath?.split('/')[0] || 'folder', skipped, source: 'browser' };
}

/**
 * 打开本机相册目录并读取其中的图片。宿主环境优先走原生目录选择 + 宿主文件读取，
 * 纯浏览器预览退回 webkitdirectory。返回 null 表示用户取消。
 */
export async function loadPhotosFromFolder(
  onProgress?: (done: number, total: number) => void,
): Promise<FolderResult | null> {
  const api = getOtoolsApi() as HostApi | undefined;
  if (api) {
    try {
      const result = await readHostFolder(onProgress);
      if (result) return result;
      // 用户在原生对话框里取消：直接结束，不再弹浏览器选择器
      return null;
    } catch (error) {
      // 宿主能力缺失时退化为浏览器目录选择
      console.warn('[christmas-tree] host folder read failed, use browser fallback', error);
    }
  }
  return readBrowserFolder(onProgress);
}
