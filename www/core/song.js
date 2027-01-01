// Песня, которая играет сейчас: её текст (LRCLIB), время каждой строки и слова, перевод строк.
// Одно и то же — в окне приложения и в тексте поверх экрана. Текст и перевод — в библиотеке на телефоне
// (library.js): песня ищется сначала там, второй раз открывается без сети
import { findLyrics } from "./lyrics.js";
import * as lib from "./library.js";
import { guessLang } from "./guess-lang.js";
import { translate, translatorReady, route, langName } from "./translate/translate.js";
import * as rm from "./bridge.js";

export const keyOf = lib.keyOf;
const HOURS6 = 216e5;
// сбой сети: первые 3 попытки — подряд, дальше — раз в 20 с (при очередной сверке с плеером)
const TRIES = 3, RETRY = 20000;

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
  // trTitle — перевод названия песни; retry — когда снова искать текст или переводить после сбоя сети
  const me = { st: null, set: rm.settings(), key: null, src: null, lines: null, plain: [], tr: [], say: [], sayLang: "", trTitle: "", from: null, status: "", retry: null, tries: { find: 0, trans: 0 } };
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

  // again — повтор после сбоя сети (счёт попыток не сбрасывается)
  async function find(src, k, again = false) {
    if (!again) me.tries = { find: 0, trans: 0 };
    me.lines = null; me.plain = []; me.tr = []; me.say = []; me.trTitle = ""; me.from = null; me.retry = null;
    if (!src) return status("");
    status("Ищу текст…");
    // сначала — библиотека. «Не нашлось» помнится 6 ч; сбой сети не запоминается — ещё раз (3 подряд, потом через 20 с).
    // Скачано заранее из плейлиста (длины песни плеер там не даёт) и длина записи не та — другая версия песни,
    // строки не в такт: один раз поискать запись этой длины
    const sec = (src.duration || 0) / 1000;
    const had = await lib.get(k);
    if (me.key !== k) return;
    let found = had?.found;
    me.own = !!had?.own;
    const otherCut = found?.lines && !had.own && sec && found.duration && Math.abs(found.duration - sec) > 3 && had.cut !== Math.round(sec);
    if (!found || (found.none && Date.now() - found.at > HOURS6) || otherCut) {
      let got;
      try { got = await findLyrics({ title: src.title, author: src.artist }, sec); }
      catch (e) {
        if (me.key !== k) return;
        if (otherCut) got = found; // нет связи — пока тот, что есть
        else {
          if (++me.tries.find < TRIES) return find(src, k, true);
          me.retry = { what: "find", at: Date.now() + RETRY };
          return status(`Текст: ${e.message} — попробую ещё`);
        }
      }
      if (me.key !== k) return;
      if (otherCut && (!got || got.none)) got = found;
      // другая запись — прежний перевод к ней не подходит
      const fresh = otherCut && got !== found;
      const saved = await lib.put(k, { title: src.title, artist: src.artist, found: got || { none: true, at: Date.now() }, ...(otherCut ? { cut: Math.round(sec) } : {}), ...(fresh ? { tr: null } : {}) });
      if (me.key !== k) return;
      found = saved.found;
    }
    if (found.none) return status("Текста не нашлось");
    if (found.instrumental) return status("Без слов");
    me.lines = found.lines ? timed(found.lines, (src.duration || 0) / 1000) : null;
    me.plain = found.lines ? found.lines.map((l) => l.text) : found.plain.split(/\r?\n/);
    status(found.lines ? "" : "Текст без времени");
    trans();
  }

  // перевод в библиотеке: tr["<из>:<на>"] = { lines, title }; trKey — им окна сообщают друг другу о готовом
  const pair = () => `${me.from}:${me.set.to}`;
  const trKey = () => `${me.key}|${pair()}`;
  const useTr = (t) => { me.tr = me.say = t?.lines || []; me.trTitle = t?.title || ""; };
  const again = (why) => {
    if (++me.tries.trans < TRIES) return trans(true);
    me.retry = { what: "trans", at: Date.now() + RETRY };
    status(`Перевод: ${why} — попробую ещё`);
  };
  async function trans(retrying = false) {
    if (!retrying) me.tries.trans = 0;
    const k = me.key;
    if (!me.plain.length) return;
    me.from = me.set.from[k] || guessLang(me.plain.join("\n"));
    // «Свой» — без перевода, голос читает строки песни на её языке; выбран язык песни — так же
    const to = me.set.to === "self" ? me.from : me.set.to;
    me.tr = []; me.trTitle = "";
    me.say = []; me.sayLang = to || "";
    if (me.retry?.what === "trans") me.retry = null;
    changed();
    if (!me.set.tr) return;
    if (!me.from) return status("Язык оригинала не узнать — выберите его");
    if (me.from === to) { me.say = me.plain; return changed(); }
    const key0 = trKey();
    const cached = (await lib.get(k))?.tr?.[pair()];
    if (me.key !== k || trKey() !== key0) return;
    if (cached?.lines?.length === me.plain.length) { useTr(cached); return status(me.lines ? "" : "Текст без времени"); }
    if (!canTranslate()) return;
    const from = me.from, key = trKey();
    // список пар не скачался — это сбой сети, а не «такого перевода нет»
    if (!(await translatorReady())) { if (me.key === k && trKey() === key) again("нет связи с переводчиком"); return; }
    if (me.key !== k || trKey() !== key) return;
    if (!route(from, to)) return status(`Перевода ${langName(from)} → ${langName(to)} пока нет`);
    status("Перевожу…");
    try {
      const title = me.src?.title || "";
      const out = await translate([...me.plain, title], from, to, (f, what) => { if (me.key === k) status(`Скачиваю переводчик (${what}) — ${Math.round(f * 100)}%`); });
      const tr = { lines: out.slice(0, me.plain.length), title: title ? out[me.plain.length] : "" };
      await lib.put(k, { tr: { [`${from}:${to}`]: tr } });
      rm.translated(key);
      if (me.key !== k || trKey() !== key) return;
      useTr(tr);
      status(me.lines ? "" : "Текст без времени");
    } catch (e) { if (me.key === k && trKey() === key) again(e.message); }
  }

  // текст — песни, что играет, или закреплённой (пока играет её −1)
  function pick() {
    const p = me.set.pin;
    const st = me.st;
    // −1: первая другая песня после закрепления — минусовка; заиграла ещё другая — −1 снимается сам
    if (p && st?.title) {
      const now = keyOf(st);
      if (now !== keyOf(p)) {
        if (!p.minus) rm.setSettings({ pin: { ...p, minus: now } });
        else if (now !== p.minus) rm.setSettings({ pin: null });
      }
    }
    const src = p || (st?.title ? { title: st.title, artist: st.artist, duration: st.duration } : null);
    const k = src ? keyOf(src) : null;
    if (k !== me.key) { me.key = k; me.src = src; find(src, k); return; }
    // был сбой сети — ещё раз, когда подошло время
    const r = me.retry;
    if (r && Date.now() >= r.at) { me.retry = null; if (r.what === "find") find(src, k, true); else trans(true); }
  }

  rm.on("state", (st) => { me.st = st; pick(); changed(); });
  rm.on("settings", (s) => {
    const old = me.set;
    me.set = { ...rm.DEFAULTS, ...s };
    pick();
    if (old.to !== me.set.to || old.tr !== me.set.tr || old.from[me.key] !== me.set.from[me.key]) trans();
    else changed();
  });
  rm.on("translated", async (key) => {
    if (key !== trKey() || me.tr.length) return;
    const t = (await lib.get(me.key))?.tr?.[pair()];
    if (key !== trKey() || !t) return;
    useTr(t);
    if (me.retry?.what === "trans") me.retry = null;
    status(me.lines ? "" : "Текст без времени");
  });
  // песню удалили из библиотеки или загрузили из файла — найти заново
  me.refind = () => { if (me.src) find(me.src, me.key); };

  me.st = rm.state();
  queueMicrotask(pick); // после того, как окно получит me (onChange обращается к нему)
  // позиция приходит при каждом изменении плеера; раз в 5 с — сверка, если плеер молчит
  setInterval(() => { me.st = rm.state(); pick(); }, 5000);
  me.retranslate = () => trans();
  return me;
}
