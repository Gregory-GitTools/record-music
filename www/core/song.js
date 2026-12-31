// Песня, которая играет сейчас: её текст (LRCLIB), время каждой строки и слова, перевод строк.
// Одно и то же — в окне приложения и в тексте поверх экрана. Текст и перевод хранятся на устройстве:
// второй раз песня открывается без сети
import { findLyrics, songOf } from "./lyrics.js";
import { guessLang } from "./guess-lang.js";
import { translate, translatorReady, route, langName } from "./translate/translate.js";
import * as rm from "./bridge.js";

const norm = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export const keyOf = (src) => { const s = songOf({ title: src.title, author: src.artist }); return `${norm(s.artist)}|${norm(s.title)}`; };
const load = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* память полна — найдём заново */ } };
const DAY = 864e5;

// время слов: из текста (расширенный LRC) или по длине слов — строка «поётся» почти до следующей, но не дольше,
// чем её можно спеть (после строки — проигрыш). Прежняя оценка (0,09 с на букву) закрашивала слова раньше
// пения (Грегори 2026-12-31: «слова бегут сильно вперёд»)
function timed(lines, duration) {
  return lines.map((l, i) => {
    const nxt = lines[i + 1]?.t ?? (duration || l.t + 6);
    const end = Math.max(l.t + 0.5, Math.min(nxt - 0.25, l.t + Math.max(2, l.text.length * 0.2 + 1.5)));
    let words;
    if (l.words) {
      words = l.words.map((w, j) => ({ w: w.w, t: w.t, end: l.words[j + 1]?.t ?? Math.min(nxt, w.t + Math.max(0.4, w.w.length * 0.12)) }));
    } else {
      const ws = l.text.split(/\s+/).filter(Boolean);
      const total = ws.reduce((a, w) => a + w.length + 1, 0) || 1;
      let at = l.t;
      words = ws.map((w) => { const d = ((end - l.t) * (w.length + 1)) / total; const o = { w, t: at, end: at + d }; at += d; return o; });
    }
    return { t: l.t, end, text: l.text, words };
  });
}

// canTranslate() — переводить ли в этом окне (второе окно возьмёт готовый перевод из памяти)
export function createSong({ canTranslate = () => true, onChange = () => {} } = {}) {
  const me = { st: null, set: rm.settings(), key: null, src: null, lines: null, plain: [], tr: [], from: null, status: "" };
  const changed = () => onChange(me);
  const status = (s) => { me.status = s; changed(); };

  me.shift = () => (me.key && me.set.shift[me.key]) || 0;
  // время песни сейчас, с — с поправкой «сдвиг текста»
  me.now = () => rm.position(me.st) / 1000 + me.shift();
  // номер строки, которая поётся (или последней спетой); -1 — до первой
  me.index = (now = me.now()) => {
    if (!me.lines) return -1;
    let i = -1;
    for (let k = 0; k < me.lines.length && me.lines[k].t <= now + 0.15; k++) i = k;
    return i;
  };

  async function find(src, k) {
    me.lines = null; me.plain = []; me.tr = []; me.from = null;
    if (!src) return status("");
    status("Ищу текст…");
    // rm-ly2: найденное прежним поиском (мог взять чужую песню) — найти заново
    let found = load("rm-ly2:" + k);
    if (!found || (found.none && Date.now() - found.at > DAY)) {
      found = await findLyrics({ title: src.title, author: src.artist }, (src.duration || 0) / 1000);
      if (me.key !== k) return;
      found = found || { none: true, at: Date.now() };
      save("rm-ly2:" + k, found);
    }
    if (me.key !== k) return;
    if (found.none) return status("Текста не нашлось");
    if (found.instrumental) return status("Без слов");
    me.lines = found.lines ? timed(found.lines, (src.duration || 0) / 1000) : null;
    me.plain = found.lines ? found.lines.map((l) => l.text) : found.plain.split(/\r?\n/);
    status(found.lines ? "" : "Текст без времени");
    trans();
  }

  const trKey = () => `rm-tr:${me.key}:${me.from}:${me.set.to}`;
  async function trans() {
    const k = me.key, to = me.set.to;
    if (!me.plain.length) return;
    me.from = me.set.from[k] || guessLang(me.plain.join("\n"));
    me.tr = [];
    changed();
    if (!me.set.tr) return;
    if (!me.from) return status("Язык песни не узнать — выберите его");
    if (me.from === to) return;
    const cached = load(trKey());
    if (cached) { me.tr = cached; return status(me.lines ? "" : "Текст без времени"); }
    if (!canTranslate()) return;
    await translatorReady();
    if (me.key !== k) return;
    if (!route(me.from, to)) return status(`Перевода ${langName(me.from)} → ${langName(to)} пока нет`);
    status("Перевожу…");
    try {
      const tr = await translate(me.plain, me.from, to, (f, what) => { if (me.key === k) status(`Скачиваю переводчик (${what}) — ${Math.round(f * 100)}%`); });
      save(`rm-tr:${k}:${me.from}:${to}`, tr);
      rm.translated(`rm-tr:${k}:${me.from}:${to}`);
      if (me.key !== k || me.set.to !== to) return;
      me.tr = tr;
      status(me.lines ? "" : "Текст без времени");
    } catch (e) { if (me.key === k) status(`Перевод не удался: ${e.message}`); }
  }

  // текст — песни, что играет, или закреплённой (пока играет её −1)
  function pick() {
    const p = me.set.pin;
    const st = me.st;
    const src = p || (st?.title ? { title: st.title, artist: st.artist, duration: st.duration } : null);
    const k = src ? keyOf(src) : null;
    if (k !== me.key) { me.key = k; me.src = src; find(src, k); }
  }

  rm.on("state", (st) => { me.st = st; pick(); changed(); });
  rm.on("settings", (s) => {
    const old = me.set;
    me.set = { ...rm.DEFAULTS, ...s };
    pick();
    if (old.to !== me.set.to || old.tr !== me.set.tr || old.from[me.key] !== me.set.from[me.key]) trans();
    else changed();
  });
  rm.on("translated", (key) => { if (key === trKey() && !me.tr.length) { me.tr = load(key) || []; changed(); } });

  me.st = rm.state();
  queueMicrotask(pick); // после того, как окно получит me (onChange обращается к нему)
  // позиция приходит при каждом изменении плеера; раз в 5 с — сверка, если плеер молчит
  setInterval(() => { me.st = rm.state(); pick(); }, 5000);
  me.retranslate = trans;
  return me;
}
