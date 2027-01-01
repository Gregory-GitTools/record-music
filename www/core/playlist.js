// Плейлист скачивается заранее: текст и перевод каждой песни очереди плеера и плейлистов по ссылке
// («Поделиться» в YouTube Music / Spotify → Record Music) — в библиотеку (library.js),
// по одной песне с паузой, чтобы база текстов не отказывала. Дальше песни плейлиста открываются без сети.
// Запускается, когда плеер сменил очередь или песню, и кнопкой «Скачать» в настройках (без таймеров).
// Качает одно окно — то, что переводит (второе в это время берёт готовое из библиотеки)
import { findLyrics } from "./lyrics.js";
import * as lib from "./library.js";
import { guessLang } from "./guess-lang.js";
import { translate, translatorReady, route } from "./translate/translate.js";
import * as rm from "./bridge.js";

const GAP = 4000; // между песнями, мс: играющей песне остаются запросы к базе текстов
const WAIT = 60000; // база текстов отказала или нет связи — следующая попытка не раньше, мс
const HOURS6 = 216e5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// очередь плеера: [{ title, artist, duration }] (телефон — Hub.queue)
export function queue() {
  try { return JSON.parse(rm.call("queue") || "[]").filter((x) => x.title); } catch { return []; }
}

// плейлисты по ссылке: [{ link, name, tracks: [{ title, artist, duration }], at }] — общие для обоих окон
const LISTS = "rm-lists";
export function lists() { try { return JSON.parse(localStorage.getItem(LISTS)) || []; } catch { return []; } }
export function saveList(l) {
  const all = lists().filter((x) => x.link !== l.link);
  localStorage.setItem(LISTS, JSON.stringify([{ ...l, at: Date.now() }, ...all]));
}
export function dropList(link) { localStorage.setItem(LISTS, JSON.stringify(lists().filter((x) => x.link !== link))); }

// сколько песен уже в библиотеке: { all, have — проверены (со словами или «не нашлось»), words — со словами }
export async function progress(q = queue()) {
  let have = 0, words = 0;
  for (const x of q) {
    const f = (await lib.get(lib.keyOf(x)))?.found;
    if (f) have++;
    if (f && !f.none) words++;
  }
  return { all: q.length, have, words };
}

export function createPlaylist(song, canRun) {
  let busy = false, again = false, done = "", pause = 0;

  async function one(x) {
    const key = lib.keyOf(x);
    let had = await lib.get(key);
    if (!had?.found || (had.found.none && Date.now() - had.found.at > HOURS6)) {
      const got = await findLyrics({ title: x.title, author: x.artist }, (x.duration || 0) / 1000); // нет связи — бросает
      had = await lib.put(key, { title: x.title, artist: x.artist, found: got || { none: true, at: Date.now() } });
      rm.tell({ what: "stored" }); // настройкам — обновить «В библиотеке»
      await sleep(GAP);
    }
    const f = had.found, set = song.set;
    if (f.none || f.instrumental || !set.tr) return;
    const plain = f.lines ? f.lines.map((l) => l.text) : String(f.plain || "").split(/\r?\n/);
    const from = set.from[key] || guessLang(plain.join("\n")), to = set.to;
    if (!from || from === to || to === "self" || had.tr?.[`${from}:${to}`] || !(await translatorReady()) || !route(from, to)) return;
    try {
      const out = await translate([...plain, x.title], from, to);
      await lib.put(key, { tr: { [`${from}:${to}`]: { lines: out.slice(0, plain.length), title: out[plain.length] } } });
    } catch { /* перевод этой песни не вышел — переведётся, когда заиграет */ }
  }

  // force — кнопка «Скачать»: сразу, даже если очередь уже скачивалась или была пауза после отказа
  async function run(force = false) {
    if (busy) { again ||= force; return; } // пришёл новый плейлист во время скачивания — после него ещё круг
    if (!canRun()) return;
    // сначала очередь плеера, за ней плейлисты по ссылке; одна песня — один раз
    const seen = new Set();
    const q = [...queue(), ...lists().flatMap((l) => l.tracks)].filter((x) => { const k = lib.keyOf(x); return !seen.has(k) && seen.add(k); });
    const sig = JSON.stringify(q.map((x) => [x.title, x.artist]));
    if (!q.length || (!force && (sig === done || Date.now() < pause))) return;
    busy = true;
    try {
      for (const x of q) {
        if (!canRun()) return;
        if (lib.keyOf(x) !== song.key) await one(x); // играющую песню ищет сама страница
      }
      done = sig;
    } catch { pause = Date.now() + WAIT; } finally {
      busy = false;
      if (again) { again = false; run(true); }
    }
  }

  rm.on("queue", () => run());
  rm.on("state", () => run());
  rm.on("tell", (m) => { if (m?.what === "playlist") run(true); });
  setTimeout(run, 3000); // после старта — когда окно нашло свою песню
  return { run };
}
