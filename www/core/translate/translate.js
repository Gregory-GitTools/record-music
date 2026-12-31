// Переводчик без сети — тот же, что в Atlas (atlas/core/translate.js): движок Bergamot и модели Mozilla
// с сайта atlas-translate. Пары — через английский: es → en → ru. Файлы хранятся в Cache Storage
// (пара ~25 МБ, движок ~5 МБ) — второй раз не качаются и работают без сети
const HOST = "https://gregory-gittools.github.io/atlas-translate/";
const CACHE = "record-music-models";
const PIVOT = "en";
const code = (lang) => String(lang || "").toLowerCase().split(/[-_]/)[0];
export const langName = (lang) => { try { return new Intl.DisplayNames(["ru"], { type: "language" }).of(code(lang)) || lang; } catch { return lang; } };

let index = null, asked = null;
export const translatorReady = () => (asked ??= fetch(`${HOST}index.json`)
  .then((r) => (r.ok ? r.json() : null))
  .then((j) => (index = j?.pairs && j?.engine ? j : null))
  .catch(() => { asked = null; return null; }));

export function route(from, to) {
  const a = code(from), b = code(to);
  if (!index || !a || !b || a === b) return null;
  if (index.pairs[`${a}-${b}`]) return [`${a}-${b}`];
  if (index.pairs[`${a}-${PIVOT}`] && index.pairs[`${PIVOT}-${b}`]) return [`${a}-${PIVOT}`, `${PIVOT}-${b}`];
  return null;
}

// файл с сайта моделей — из кэша или скачать; onProgress(доля 0…1)
async function model(url, onProgress) {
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

async function files(from, to, onProgress) {
  await translatorReady();
  const keys = route(from, to);
  if (!keys) throw new Error(`перевода ${langName(from)} → ${langName(to)} нет`);
  const engine = await model(HOST + index.engine.file, (f) => onProgress?.(f, "движок"));
  const pairs = [];
  for (const k of keys) pairs.push([k, await model(HOST + index.pairs[k].file, (f) => onProgress?.(f, k.split("-").map(langName).join(" → ")))]);
  return { keys, engine, pairs };
}

let worker = null, seq = 0, started = null;
const waiting = new Map();
function ask(msg, transfer = []) {
  if (!worker) {
    worker = new Worker(new URL("translate-worker.js", import.meta.url));
    worker.onmessage = ({ data }) => {
      const w = waiting.get(data.id);
      waiting.delete(data.id);
      data.err ? w?.reject(new Error(data.err)) : w?.resolve(data.out);
      if (data.err && /abort|^\d+$|остановился/i.test(data.err)) restart();
    };
    worker.onerror = restart;
  }
  const id = ++seq;
  return new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }); worker.postMessage({ ...msg, id }, transfer); });
}

function restart() {
  worker?.terminate();
  worker = null;
  started = null;
  for (const w of waiting.values()) w.reject(new Error("движок перевода перезапускается"));
  waiting.clear();
}

// строки (массив) с языка from на to; пустые строки остаются пустыми
export async function translate(lines, from, to, onProgress) {
  try { return await once(lines, from, to, onProgress); } catch (e) {
    if (worker) throw e;
    return once(lines, from, to, onProgress); // движок упал и перезапущен — ещё раз, с чистой памятью
  }
}

async function once(lines, from, to, onProgress) {
  const { keys, engine, pairs } = await files(from, to, onProgress);
  started ??= engine.arrayBuffer().then((wasm) => ask({ what: "start", wasm }, [wasm])).catch((e) => { started = null; throw e; });
  await started;
  for (const [key, blob] of pairs) {
    if (await ask({ what: "has", key })) continue;
    const gz = await blob.arrayBuffer();
    await ask({ what: "load", key, gz }, [gz]);
  }
  const full = lines.filter((l) => l.trim());
  const out = full.length ? await ask({ what: "translate", keys, texts: full }) : [];
  let i = 0;
  return lines.map((l) => (l.trim() ? out[i++] : ""));
}
