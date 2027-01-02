// Большие файлы (переводчик, голоса Piper) — в Cache Storage: скачиваются один раз, дальше работают без сети.
// Мелкое (настройки голоса) — там же, как JSON. Один кэш на оба окна приложения
const CACHE = "record-music-models";

// файл по адресу — из кэша или скачать; onProgress(доля 0…1). id и title — как у model() в Atlas (не нужны здесь)
export async function model(id, { url }, onProgress) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(url);
  if (hit) return hit.blob();
  navigator.storage?.persist?.();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`не скачалось (${res.status})`);
  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    if (total) onProgress?.(got / total);
  }
  const blob = new Blob(parts);
  await cache.put(url, new Response(blob));
  return blob;
}

const keyUrl = (key) => `https://record-music.local/${encodeURIComponent(key)}`;
export async function cacheGet(key) {
  const hit = await (await caches.open(CACHE)).match(keyUrl(key));
  return hit ? hit.json() : undefined;
}
export async function cacheSet(key, value) {
  await (await caches.open(CACHE)).put(keyUrl(key), new Response(JSON.stringify(value)));
}

// скачанное (голоса, переводы) — одним файлом на другой телефон: «RMPACK 1», потом у каждого файла строка
// {"url","type","size"} и его байты. write(base64) / read(байт) — куски через телефон (Bridge.packWrite / packRead)
const CHUNK = 1 << 20;
const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const enc = new TextEncoder();

export async function cached(url) { return !!(await (await caches.open(CACHE)).match(url)); }

export async function packExport(write, onProgress) {
  const cache = await caches.open(CACHE);
  const items = [];
  for (const req of await cache.keys()) { const res = await cache.match(req); items.push({ url: req.url, type: res.headers.get("content-type") || "", blob: await res.blob() }); }
  const total = items.reduce((n, x) => n + x.blob.size, 0) || 1;
  let done = 0;
  if (!write(b64(enc.encode("RMPACK 1\n")))) throw new Error("файл не пишется");
  for (const x of items) {
    if (!write(b64(enc.encode(JSON.stringify({ url: x.url, type: x.type, size: x.blob.size }) + "\n")))) throw new Error("файл не пишется");
    for (let at = 0; at < x.blob.size; at += CHUNK) {
      if (!write(b64(new Uint8Array(await x.blob.slice(at, at + CHUNK).arrayBuffer())))) throw new Error("файл не пишется");
      done += Math.min(CHUNK, x.blob.size - at);
      onProgress?.(done / total);
    }
  }
  return items.length;
}

export async function packImport(read, onProgress) {
  let buf = new Uint8Array(0), eof = false;
  const more = () => {
    const s = eof ? "" : read(CHUNK);
    if (!s) { eof = true; return false; }
    const bin = atob(s), add = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) add[i] = bin.charCodeAt(i);
    const all = new Uint8Array(buf.length + add.length);
    all.set(buf); all.set(add, buf.length);
    buf = all;
    return true;
  };
  const line = () => {
    for (;;) {
      const i = buf.indexOf(10);
      if (i >= 0) { const t = new TextDecoder().decode(buf.subarray(0, i)); buf = buf.slice(i + 1); return t; }
      if (!more()) return null;
    }
  };
  if (line() !== "RMPACK 1") throw new Error("это не файл голосов и переводов");
  const cache = await caches.open(CACHE);
  let n = 0;
  for (let head = line(); head; head = line()) {
    const { url, type, size } = JSON.parse(head);
    const parts = [];
    for (let left = size; left > 0;) {
      if (!buf.length && !more()) throw new Error("файл оборван");
      const take = buf.subarray(0, Math.min(left, buf.length));
      parts.push(take.slice());
      buf = buf.slice(take.length);
      left -= take.length;
    }
    await cache.put(url, new Response(new Blob(parts), { headers: type ? { "content-type": type } : {} }));
    n++;
    onProgress?.(n);
  }
  return n;
}
