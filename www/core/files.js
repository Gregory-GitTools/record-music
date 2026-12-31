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
