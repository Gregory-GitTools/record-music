// Окно приложения: что играет, весь текст песни караоке с переводом, кнопки плеера, −1 и настройки текста
import * as rm from "./bridge.js";
import { createSong } from "./song.js";
import { songOf } from "./lyrics.js";
import { lineEl, paint } from "./karaoke.js";
import { langName } from "./translate/translate.js";

const $ = (id) => document.getElementById(id);
// языки, для которых есть перевод (пары через английский на сайте моделей Atlas)
const FROM = ["en", "ru", "et", "es", "fr", "it", "pt", "hr", "bs", "hu", "el", "vi", "ja", "ar"];
const TO = ["ru", "en", "et"];

// переводит окно приложения, только пока нет текста поверх экрана (переводит он — двум движкам тесно в памяти)
const song = createSong({ canTranslate: () => !rm.call("overlayOn"), onChange: render });
let rows = [], drawn = null, lastLine = -1;

const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
let toastTimer = 0;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 3500);
}

function render() {
  const st = song.st || {};
  const s = song.set;
  $("gate").hidden = st.access !== false;
  $("idle").hidden = st.access === false || !!st.title || !!s.pin;
  $("lyrics").hidden = !$("gate").hidden || !$("idle").hidden;
  const src = s.pin || st;
  $("title").textContent = src.title || "";
  $("artist").textContent = s.pin ? `${src.artist || ""} · −1: ${st.title || "…"}` : st.artist || "";
  $("state").textContent = song.status;
  $("play-icon").setAttribute("d", st.playing ? "M6 19h4V5H6zm8-14v14h4V5z" : "M8 5v14l11-7z");
  $("minus").classList.toggle("on", !!s.pin);
  $("overlay").classList.toggle("on", !!rm.call("overlayOn"));
  document.documentElement.style.setProperty("--size", s.size + "px");
  $("lyrics").classList.toggle("no-tr", !s.tr);
  // текст строим заново, только когда сменилась песня или пришёл перевод
  const sig = [song.key, song.plain.length, song.tr.length].join("|");
  if (sig !== drawn) {
    drawn = sig;
    const lines = song.lines || song.plain.map((text) => ({ text, words: null }));
    rows = lines.map((l, i) => {
      const el = lineEl(l, song.tr[i]);
      if (song.lines) el.onclick = () => rm.control("seek", Math.max(0, (l.t - song.shift()) * 1000));
      return el;
    });
    $("lyrics").replaceChildren(...rows);
    $("lyrics").classList.toggle("plain", !song.lines);
    $("lyrics").scrollTop = 0;
    lastLine = -1;
  }
  renderSheet();
}

function tick() {
  const st = song.st || {};
  const now = song.now();
  const dur = (st.duration || 0) / 1000;
  const pos = rm.position(st) / 1000;
  $("t-now").textContent = fmt(pos);
  $("t-all").textContent = fmt(dur);
  $("fill").style.width = dur ? `${Math.min(100, (pos / dur) * 100)}%` : "0";
  if (song.lines && rows.length === song.lines.length) {
    const i = song.index(now);
    if (i !== lastLine) {
      rows[lastLine]?.classList.remove("now");
      if (lastLine >= 0) paint(rows[lastLine], song.lines[lastLine], Infinity);
      rows[i]?.classList.add("now");
      rows[i]?.scrollIntoView({ block: "center", behavior: "smooth" });
      lastLine = i;
    }
    if (i >= 0) paint(rows[i], song.lines[i], now);
  }
  requestAnimationFrame(tick);
}

// −1: текст этой песни закрепляется, YouTube Music ищет её минусовку; второе нажатие — открепить
function minus() {
  if (song.set.pin) { rm.setSettings({ pin: null }); return; }
  if (!song.src?.title) { toast("Сначала включите песню"); return; }
  const g = songOf({ title: song.src.title, author: song.src.artist });
  rm.setSettings({ pin: { ...song.src } });
  const ru = song.from === "ru" || /\p{Script=Cyrillic}/u.test(g.title + g.artist);
  const q = `${g.artist} ${g.title} ${ru ? "минус" : "karaoke"}`.trim();
  if (rm.isApp) rm.call("search", q);
  else window.open("https://music.youtube.com/search?q=" + encodeURIComponent(q));
}

// ---------- настройки текста ----------
function renderSheet() {
  const s = song.set;
  for (const b of document.querySelectorAll("[data-show]")) b.classList.toggle("on", String(+s.show) === b.dataset.show);
  for (const b of document.querySelectorAll("[data-place]")) b.classList.toggle("on", s.place === b.dataset.place);
  for (const b of document.querySelectorAll("[data-shade]")) b.classList.toggle("on", String(+s.shade) === b.dataset.shade);
  for (const b of document.querySelectorAll("[data-tr]")) b.classList.toggle("on", String(+s.tr) === b.dataset.tr);
  $("size").textContent = s.size;
  const sh = song.shift();
  $("shift").textContent = `${sh > 0 ? "+" : ""}${sh.toLocaleString("ru")} с`;
  $("to").value = s.to;
  const manual = song.key && s.from[song.key];
  $("from").options[0].text = song.from && !manual ? `Сам: ${langName(song.from)}` : "Сам";
  $("from").value = manual || "auto";
}

function perSong(field, value) {
  if (!song.key) return;
  const all = { ...song.set[field] };
  if (value === null || value === 0) delete all[song.key]; else all[song.key] = value;
  rm.setSettings({ [field]: all });
}

$("from").replaceChildren(new Option("Сам", "auto"), ...FROM.map((c) => new Option(langName(c), c)));
$("to").replaceChildren(...TO.map((c) => new Option(langName(c), c)));
$("from").onchange = () => perSong("from", $("from").value === "auto" ? null : $("from").value);
$("to").onchange = () => rm.setSettings({ to: $("to").value });
for (const b of document.querySelectorAll("[data-show]")) b.onclick = () => rm.setSettings({ show: b.dataset.show === "1" });
for (const b of document.querySelectorAll("[data-place]")) b.onclick = () => rm.setSettings({ place: b.dataset.place });
for (const b of document.querySelectorAll("[data-shade]")) b.onclick = () => rm.setSettings({ shade: b.dataset.shade === "1" });
for (const b of document.querySelectorAll("[data-tr]")) b.onclick = () => rm.setSettings({ tr: b.dataset.tr === "1" });
$("size-minus").onclick = () => rm.setSettings({ size: Math.max(14, song.set.size - 2) });
$("size-plus").onclick = () => rm.setSettings({ size: Math.min(48, song.set.size + 2) });
$("shift-minus").onclick = () => perSong("shift", Math.round((song.shift() - 0.5) * 10) / 10);
$("shift-plus").onclick = () => perSong("shift", Math.round((song.shift() + 0.5) * 10) / 10);

// ---------- кнопки ----------
$("settings-btn").onclick = () => { $("sheet").hidden = !$("sheet").hidden; $("settings-btn").classList.toggle("on", !$("sheet").hidden); };
$("sheet-close").onclick = () => { $("sheet").hidden = true; $("settings-btn").classList.remove("on"); };
$("play").onclick = () => rm.control("toggle");
$("next").onclick = () => rm.control("next");
$("prev").onclick = () => rm.control("prev");
$("minus").onclick = minus;
$("access").onclick = () => rm.call("openAccess");
$("open-player").onclick = () => rm.call("openPlayer");
$("overlay").onclick = () => {
  if (!rm.isApp) return toast("Текст поверх экрана — в приложении на телефоне");
  const on = !rm.call("overlayOn");
  rm.call("overlay", on);
  setTimeout(render, 400);
};
$("track").onclick = (e) => {
  const r = $("track").getBoundingClientRect();
  const d = song.st?.duration || 0;
  if (d) rm.control("seek", ((e.clientX - r.left) / r.width) * d);
};
// вернулся в приложение (выдал разрешение, включил песню) — обновить
document.addEventListener("visibilitychange", () => { if (!document.hidden) { song.st = rm.state(); render(); } });

render();
requestAnimationFrame(tick);
