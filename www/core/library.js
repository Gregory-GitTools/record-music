// Библиотека песен на телефоне: текст (со временем строк и слов), перевод на каждый язык, длина песни.
// Песня ищется сначала здесь, в сеть — только если её нет. Песни плейлиста скачиваются заранее (playlist.js).
// Хранится в Cache Storage (места много, общий для обоих окон); выгружается в файл и загружается из файла —
// так же добавляются свои песни (own: их текст не ищется и не заменяется найденным).
// Запись: { key, title, artist, found, tr: { "<из>:<на>": { lines, title } }, own, at }
// found — найденное: { lines, plain, instrumental, duration, song } или { none: true, at } — «не нашлось»
import { parseLrc, songOf, sameTitle } from "./lyrics.js";

const CACHE = "record-music-library";
const url = (key) => `https://record-music.local/song/${encodeURIComponent(key)}`;
const norm = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export const keyOf = (src) => { const s = songOf({ title: src.title, author: src.artist }); return `${norm(s.artist)}|${norm(s.title)}`; };
const open = () => caches.open(CACHE);

// прежнее хранилище (до 1.20): rm-ly2:<key> — текст, rm-tr2:<key>:<из>:<на> — перевод — переносится один раз
const moved = (async () => {
  const old = Object.keys(localStorage).filter((k) => k.startsWith("rm-ly2:") || k.startsWith("rm-tr2:"));
  if (!old.length) return;
  const songs = {};
  const at = (key) => (songs[key] ??= { key, title: "", artist: "", found: null, tr: {}, at: Date.now() });
  for (const k of old) {
    let v = null;
    try { v = JSON.parse(localStorage.getItem(k)); } catch { /* испорчено */ }
    if (k.startsWith("rm-ly2:")) { const s = at(k.slice(7)); s.found = v; s.title = v?.song?.title || ""; s.artist = v?.song?.artist || ""; }
    else { const m = k.slice(7).match(/^(.*):([^:]*):([^:]*)$/); if (m && v?.lines) at(m[1]).tr[`${m[2]}:${m[3]}`] = v; }
  }
  const c = await open();
  for (const s of Object.values(songs)) if (s.found && !(await c.match(url(s.key)))) await c.put(url(s.key), new Response(JSON.stringify(s)));
  for (const k of old) localStorage.removeItem(k);
})().catch(() => {});

export async function get(key) {
  await moved;
  const hit = await (await open()).match(url(key));
  if (!hit) return null;
  const s = await hit.json();
  // найдено до 1.23 по соседу с тем же альбомом — текст чужой песни: искать заново
  const t = s.found?.song?.title;
  if (t && !s.own && s.title && !sameTitle(songOf({ title: s.title, author: s.artist }).title, t)) s.found = null;
  return s;
}

// дописать в запись (второе окно могло сохранить своё — переводы складываются, найденный текст не затирается «не нашлось»)
export async function put(key, patch) {
  const was = (await get(key)) || { key, title: "", artist: "", found: null, tr: {}, at: 0 };
  if (was.own && patch.found) delete patch.found; // свою песню найденное не заменяет
  if (patch.found?.none && was.found && !was.found.none) delete patch.found;
  // tr: null — перевод к другой записи не подходит, стереть
  const s = { ...was, ...patch, tr: patch.tr === null ? {} : { ...was.tr, ...patch.tr }, at: Date.now() };
  await (await open()).put(url(key), new Response(JSON.stringify(s)));
  return s;
}

export async function list() {
  await moved;
  const c = await open();
  const out = [];
  for (const req of await c.keys()) { try { out.push(await (await c.match(req)).json()); } catch { /* испорчена */ } }
  return out;
}

export const remove = async (key) => (await open()).delete(url(key));
export const clear = () => caches.delete(CACHE);

// ---- файл библиотеки: текст — в LRC, чтобы его можно было править и писать свои песни ----
const stamp = (t) => { const m = Math.floor(t / 60), s = t - m * 60; return `${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`; };
const toLrc = (lines) => lines.map((l) => `[${stamp(l.t)}]` + (l.words ? l.words.map((w) => ` <${stamp(w.t)}>${w.w}`).join("") : ` ${l.text}`)).join("\n");

export async function exportText() {
  const songs = (await list()).filter((s) => s.found && !s.found.none).map((s) => ({
    title: s.title || s.found.song?.title || "", artist: s.artist || s.found.song?.artist || "",
    duration: s.found.duration || 0, own: !!s.own, instrumental: !!s.found.instrumental,
    lrc: s.found.lines ? toLrc(s.found.lines) : "", plain: s.found.lines ? "" : s.found.plain || "",
    tr: s.tr,
  }));
  return JSON.stringify({ app: "Record Music", songs }, null, 1);
}

// песни из файла: { songs: [{ title, artist, lrc | plain, own, tr }] }. Своя (own или нет в библиотеке) —
// заменяет; найденная не затирает свою. → сколько песен взято
export async function importText(text) {
  const data = JSON.parse(text);
  let n = 0;
  for (const x of data.songs || []) {
    if (!x?.title || !(x.lrc || x.plain || x.instrumental)) continue;
    const key = keyOf(x);
    const found = { lines: parseLrc(x.lrc), plain: x.plain || "", instrumental: !!x.instrumental, duration: x.duration || 0, song: { title: x.title, artist: x.artist || "" } };
    if (!found.lines && !found.plain && x.lrc) found.plain = x.lrc;
    if (found.lines) found.plain = found.lines.map((l) => l.text).join("\n");
    const was = await get(key);
    if (x.own && was) await remove(key); // своя песня из файла — вместо той, что была
    await put(key, { title: x.title, artist: x.artist || "", found, tr: x.tr || {}, own: !!x.own || !!was?.own });
    n++;
  }
  return n;
}
