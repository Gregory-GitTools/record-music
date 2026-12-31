// Окно приложения: что играет, весь текст песни караоке с переводом, кнопки плеера, −1 и настройки текста
import * as rm from "./bridge.js";
import { createSong } from "./song.js";
import { songOf } from "./lyrics.js";
import { lineEl, paint } from "./karaoke.js";
import { langName } from "./translate/translate.js";
import { piperVoices, phoneVoices, voiceId, sample } from "./voice.js";

const $ = (id) => document.getElementById(id);
// языки, для которых есть перевод (пары через английский на сайте моделей Atlas)
const FROM = ["en", "ru", "et", "es", "fr", "it", "pt", "hr", "bs", "hu", "el", "vi", "ja", "ar"];
// на какие языки переводить: пары через английский есть для всех языков песни
const TO = ["ru", "en", "et", "it", "es", "fr", "pt", "el", "hu", "hr", "bs", "vi", "ja", "ar"];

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

// −1: текст этой песни закрепляется, играющий плеер (YouTube Music или Spotify) ищет её минусовку; второе нажатие — открепить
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
  const v = voiceSet();
  for (const b of document.querySelectorAll("[data-von]")) b.classList.toggle("on", String(+v.on) === b.dataset.von);
  for (const b of document.querySelectorAll("[data-quiet]")) b.classList.toggle("on", String(+v.quiet) === b.dataset.quiet);
  for (const b of document.querySelectorAll("[data-when]")) b.classList.toggle("on", v.when === b.dataset.when);
  const num = (x) => x.toLocaleString("ru", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  $("pitch").textContent = num(v.pitch);
  $("rate").textContent = num(v.rate);
  $("vol").textContent = `${Math.round(v.volume * 100)}%`;
  voiceList();
}

// ---------- голос перевода ----------
const voiceSet = () => ({ ...rm.DEFAULTS.voice, ...song.set.voice });
const setVoice = (patch) => rm.setSettings({ voice: { ...voiceSet(), ...patch } });
const clamp = (x, a, b) => Math.round(Math.min(b, Math.max(a, x)) * 10) / 10;

// выбор голоса — свой для каждого языка перевода: голоса телефона и свои (Piper)
let listed = "";
function voiceList() {
  const to = song.set.to, phone = phoneVoices(to) ?? [], own = piperVoices(to);
  const hasPhone = phone.length > 0 || phoneVoices(to) === null;
  const sig = [to, hasPhone, ...phone.map((x) => x.id), ...own.map((x) => x.id)].join(",");
  if (sig !== listed) {
    listed = sig;
    const groups = [];
    if (hasPhone) {
      const g = document.createElement("optgroup");
      g.label = "Телефон";
      g.append(new Option("Обычный", "tts:"), ...phone.map((x) => new Option(x.name, x.id)));
      groups.push(g);
    }
    if (own.length) {
      const g = document.createElement("optgroup");
      g.label = to === "ru" ? "Свои — скачать ~95 МБ" : "Свой — скачать ~95 МБ";
      g.append(...own.map((x) => new Option(x.name, x.id)));
      groups.push(g);
    }
    $("voice").replaceChildren(...groups);
  }
  $("voice").value = voiceId(song.set);
}
rm.on("voices", () => { listed = ""; voiceList(); });

$("voice").onchange = () => setVoice({ by: { ...voiceSet().by, [song.set.to]: $("voice").value } });
for (const b of document.querySelectorAll("[data-von]")) b.onclick = () => {
  const on = b.dataset.von === "1";
  setVoice({ on });
  // реплики голосу даёт текст поверх экрана — он нужен включённым (сам текст можно спрятать)
  if (on && rm.isApp && !rm.call("overlayOn")) { rm.call("overlay", true); setTimeout(render, 400); }
};
for (const b of document.querySelectorAll("[data-quiet]")) b.onclick = () => setVoice({ quiet: b.dataset.quiet === "1" });
for (const b of document.querySelectorAll("[data-when]")) b.onclick = () => setVoice({ when: b.dataset.when });
$("pitch-minus").onclick = () => setVoice({ pitch: clamp(voiceSet().pitch - 0.1, 0.5, 2) });
$("pitch-plus").onclick = () => setVoice({ pitch: clamp(voiceSet().pitch + 0.1, 0.5, 2) });
$("rate-minus").onclick = () => setVoice({ rate: clamp(voiceSet().rate - 0.1, 0.5, 2) });
$("rate-plus").onclick = () => setVoice({ rate: clamp(voiceSet().rate + 0.1, 0.5, 2) });
// громкость голоса — от 1 % («бубнит» под музыку): внизу шаги мельче
const VOLUMES = [0.01, 0.02, 0.03, 0.05, 0.07, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
const volStep = (d) => {
  const v = voiceSet().volume;
  const i = d > 0 ? VOLUMES.findIndex((x) => x > v + 1e-6) : VOLUMES.findLastIndex((x) => x < v - 1e-6);
  return i < 0 ? v : VOLUMES[i];
};
$("vol-minus").onclick = () => setVoice({ volume: volStep(-1) });
$("vol-plus").onclick = () => setVoice({ volume: volStep(1) });
$("sample").onclick = async () => {
  if (!rm.isApp) return toast("Голос — в приложении на телефоне");
  try { await sample(song.set, (t) => { $("voice-state").textContent = t; }); }
  catch (e) { $("voice-state").textContent = `Голос не загрузился: ${e.message}`; }
};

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

// ---------- обновление приложения (Updater.java: выпуски на GitHub) ----------
function renderUpdate(u) {
  if (!u?.now) return;
  $("app-row").hidden = false;
  $("app-ver").textContent = u.now;
  const pct = u.size ? Math.round((u.got / u.size) * 100) : 0;
  $("upd").textContent = {
    new: `Обновить до ${u.ver}`, load: `Скачиваю ${pct}%`, install: "Устанавливаю…", error: u.error || "Ошибка",
  }[u.state] || (u.checked ? "Последняя" : "Проверить");
  $("upd").classList.toggle("new", u.state === "new");
  $("upd").disabled = u.state === "load" || u.state === "install";
  $("upd-dot").hidden = u.state !== "new";
  $("upd").onclick = () => rm.call(u.state === "new" || (u.state === "error" && u.ver) ? "installUpdate" : "checkUpdate");
}
rm.on("update", renderUpdate);
try { renderUpdate(JSON.parse(rm.call("update") || "null")); } catch { /* браузер */ }

// ---------- кнопки ----------
$("settings-btn").onclick = () => { $("sheet").hidden = !$("sheet").hidden; $("settings-btn").classList.toggle("on", !$("sheet").hidden); };
$("sheet-close").onclick = () => { $("sheet").hidden = true; $("settings-btn").classList.remove("on"); };
$("play").onclick = () => rm.control("toggle");
$("next").onclick = () => rm.control("next");
$("prev").onclick = () => rm.control("prev");
$("minus").onclick = minus;
$("access").onclick = () => rm.call("openAccess");
$("open-ytm").onclick = () => rm.call("openPlayer", "ytm");
$("open-spotify").onclick = () => rm.call("openPlayer", "spotify");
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
