// Библиотека играет по списку: касание песни — плеер находит и включает её (Hub.search), песня кончилась —
// следующая ниже по списку. Очередь — в localStorage, общая для окна приложения и нотки: ведёт одно окно
// (как playlist.js). Другая песня посреди очереди (выбрали в плеере сами) — очередь снимается
import { sameTitle } from "./lyrics.js";
import * as rm from "./bridge.js";

const KEY = "rm-libq";
const WAIT = 20000; // плеер не включил песню за это время — следующая
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
const save = (q) => (q ? localStorage.setItem(KEY, JSON.stringify(q)) : localStorage.removeItem(KEY));
const same = (st, x) => !!st?.title && sameTitle(st.title, x.title);

// items — [{ title, artist }] начиная с нажатой песни
export function playList(items) {
  save({ items, i: 0, on: false, at: Date.now() });
  rm.tell({ what: "libq" });
}

export function createLibQueue(canRun) {
  let timer = 0;
  function go(q) {
    if (q.i >= q.items.length) return save(null);
    const x = q.items[q.i];
    Object.assign(q, { on: false, at: Date.now() });
    save(q);
    rm.call("search", `${x.title} ${x.artist}`.trim());
  }
  function check() {
    clearTimeout(timer);
    const q = load();
    if (!q || !canRun()) return;
    const st = rm.state(), x = q.items[q.i];
    if (!q.at) return go(q); // только что нажали
    if (same(st, x)) {
      const left = (st.duration || 0) - rm.position(st);
      const end = st.playing ? Date.now() + left : 0; // когда кончится (пауза — неизвестно)
      if (!q.on || Math.abs((q.end || 0) - end) > 3000) { q.on = true; q.end = end; save(q); }
      // за полторы секунды до конца — следующая: плеер не успевает включить своё
      if (st.playing && st.duration) timer = setTimeout(() => { const n = load(); if (n && same(rm.state(), x) && (rm.state().duration - rm.position(rm.state())) < 2500) { n.i++; go(n); } else check(); }, Math.max(0, left - 1500));
      return;
    }
    if (q.on) {
      // наша песня сменилась у конца — следующая; посреди песни выбрали в плеере другую — очередь снята
      if (st.title && q.end && Date.now() > q.end - 15000) { q.i++; go(q); } else save(null);
      return;
    }
    if (Date.now() - q.at > WAIT) { q.i++; go(q); } else timer = setTimeout(check, WAIT - (Date.now() - q.at) + 100);
  }
  // «дальше» в окне с текстом — следующая песня списка, а не плеера
  function next() {
    const q = load();
    if (!q) return false;
    q.i++;
    go(q);
    return true;
  }
  rm.on("state", check);
  rm.on("tell", (m) => { if (m?.what === "libq") check(); });
  setTimeout(check, 2000);
  return { next };
}
