// Окно приложения: что играет, весь текст песни караоке с переводом, кнопки плеера, −1 и настройки текста
import * as rm from "./bridge.js";
import { createSong } from "./song.js";
import { songOf } from "./lyrics.js";
import { lineEl, paint } from "./karaoke.js";
import { langName } from "./translate/translate.js";
import { piperVoices, phoneVoices, voiceId, sample, createVoice } from "./voice.js";

const $ = (id) => document.getElementById(id);
// языки, для которых есть перевод (пары через английский на сайте моделей Atlas)
const FROM = ["en", "ru", "et", "es", "fr", "it", "pt", "hr", "bs", "hu", "el", "vi", "ja", "ar"];
// на какие языки переводить: пары через английский есть для всех языков песни
const TO = ["ru", "en", "et", "it", "es", "fr", "pt", "el", "hu", "hr", "bs", "vi", "ja", "ar"];

// переводит окно приложения, только пока нет текста поверх экрана (переводит он — двум движкам тесно в памяти)
const song = createSong({ canTranslate: () => !rm.call("overlayOn"), onChange: render });
// голос перевода из окна приложения — пока нет текста поверх экрана (есть — реплики даёт он, даже спрятанный)
const voice = createVoice(song, { active: () => rm.isApp && !rm.call("overlayOn") });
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
  $("title-tr").textContent = song.trTitle && song.trTitle !== src.title ? song.trTitle : "";
  $("artist").textContent = s.pin ? `${src.artist || ""} · −1: ${st.title || "…"}` : st.artist || "";
  $("state").textContent = song.status;
  $("play-icon").setAttribute("d", st.playing ? "M6 19h4V5H6zm8-14v14h4V5z" : "M8 5v14l11-7z");
  $("minus").classList.toggle("on", !!s.pin);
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
  renderPlayers();
  voice.update();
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

// −1: текст этой песни закрепляется, играющий плеер сразу включает её минусовку (Hub.search); второе нажатие — открепить.
// Минусовка кончилась и заиграла другая песня — −1 снимается сам (song.js pick)
function minus() {
  if (song.set.pin) { rm.setSettings({ pin: null }); toast("−1 выключен: текст — у той песни, что играет"); return; }
  if (!song.src?.title) { toast("Сначала включите песню"); return; }
  const g = songOf({ title: song.src.title, author: song.src.artist });
  rm.setSettings({ pin: { title: song.src.title, artist: song.src.artist, duration: song.src.duration } });
  toast("−1: включаю минусовку, текст этой песни остаётся");
  const ru = song.from === "ru" || /\p{Script=Cyrillic}/u.test(g.title + g.artist);
  const q = `${g.artist} ${g.title} ${ru ? "минус" : "karaoke"}`.trim();
  if (rm.isApp) rm.call("search", q);
  else window.open("https://music.youtube.com/search?q=" + encodeURIComponent(q));
}

// ---------- настройки текста ----------
function renderSheet() {
  const s = song.set;
  $("show").checked = s.show;
  // без текста у нотки — его место и подложка ни к чему (в окне приложения текст есть всегда)
  for (const el of document.querySelectorAll(".by-show")) el.classList.toggle("off", !s.show);
  $("spot").value = s.spot;
  // «Специальные возможности» → Record Music: нотка без предупреждения Android
  $("quiet-row").hidden = !rm.isApp;
  const quiet = !!rm.call("quietOn");
  $("quiet").textContent = quiet ? "Убрано" : "Убрать";
  $("quiet").classList.toggle("on", quiet);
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
  $("von").checked = v.on;
  $("voice-sec").classList.toggle("off", !v.on);
  $("dim").checked = v.dim;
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
$("von").onchange = () => {
  const on = $("von").checked;
  setVoice({ on });
  // реплики голосу даёт текст поверх экрана — он нужен включённым (сам текст можно спрятать)
  if (on && rm.isApp && !rm.call("overlayOn")) { rm.call("overlay", true); setTimeout(render, 400); }
};
$("dim").onchange = () => setVoice({ dim: $("dim").checked });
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
// поделиться: ссылка на последнюю версию — там файл для установки
const SHARE = "Record Music — текст песни, перевод и голос поверх YouTube Music и Spotify: https://github.com/Gregory-GitTools/record-music/releases/latest";
$("share").onclick = async () => {
  if (rm.isApp) return rm.call("share", SHARE);
  try { await navigator.share({ text: SHARE }); }
  catch { await navigator.clipboard?.writeText(SHARE).catch(() => {}); toast("Ссылка скопирована"); }
};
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
$("show").onchange = () => rm.setSettings({ show: $("show").checked });
// свернуть / развернуть раздел настроек — помнится на этом устройстве
const folded = (() => { try { return JSON.parse(localStorage.getItem("rm-fold")) || {}; } catch { return {}; } })();
for (const b of document.querySelectorAll("[data-fold]")) {
  const sec = $(b.dataset.fold);
  const set = (closed) => { sec.classList.toggle("closed", closed); b.classList.toggle("closed", closed); };
  set(!!folded[b.dataset.fold]);
  b.onclick = () => { folded[b.dataset.fold] = !folded[b.dataset.fold]; set(folded[b.dataset.fold]); localStorage.setItem("rm-fold", JSON.stringify(folded)); };
}
$("quiet").onclick = () => rm.call("openQuiet");
$("spot").onchange = () => rm.setSettings({ spot: $("spot").value });
for (const b of document.querySelectorAll("[data-shade]")) b.onclick = () => rm.setSettings({ shade: b.dataset.shade === "1" });
for (const b of document.querySelectorAll("[data-tr]")) b.onclick = () => rm.setSettings({ tr: b.dataset.tr === "1" });
$("size-minus").onclick = () => rm.setSettings({ size: Math.max(14, song.set.size - 2) });
$("size-plus").onclick = () => rm.setSettings({ size: Math.min(48, song.set.size + 2) });
$("shift-minus").onclick = () => perSong("shift", Math.round((song.shift() - 0.5) * 10) / 10);
$("shift-plus").onclick = () => perSong("shift", Math.round((song.shift() + 0.5) * 10) / 10);

// ---------- значки строк настроек (data-i) ----------
const ICONS = {
  app: "M17 1H7a2 2 0 0 0-2 2v18c0 1.1.9 2 2 2h10a2 2 0 0 0 2-2V3a2 2 0 0 0-2-2m0 18H7V5h10zm-1-6h-3V8h-2v5H8l4 4z",
  text: "M20 4H4a2 2 0 0 0-2 2v12c0 1.1.9 2 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2M4 12h4v2H4zm10 6H4v-2h10zm6 0h-4v-2h4zm0-4H10v-2h10z",
  overlay: "M19 7h-8v6h8zm2-4H3a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h18a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2m0 16H3V5h18z",
  size: "M9 4v3h5v12h3V7h5V4zm-6 8h3v7h3v-7h3V9H3z",
  place: "M8 19h3v4h2v-4h3l-4-4zm8-14h-3V1h-2v4H8l4 4zM4 11v2h16v-2z",
  quiet: "M20 18.69 7.84 6.14 5.27 3.49 4 4.76l2.8 2.8v.01c-.52.99-.8 2.16-.8 3.42v5l-2 2v1h13.73l2 2L21 19.72zM12 22c1.11 0 2-.89 2-2h-4c0 1.11.89 2 2 2m6-7.32V11c0-3.08-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68c-.15.03-.29.08-.42.12-.1.03-.2.07-.3.11h-.01c-.01 0-.01 0-.02.01-.23.09-.46.2-.68.31 0 0-.01 0-.01.01z",
  shade: "M17.66 8 12 2.35 6.34 8A8 8 0 0 0 4 13.64c0 2 .78 4.11 2.34 5.67a8 8 0 0 0 11.32 0A8 8 0 0 0 17.66 8M6 14c.01-2 .62-3.27 1.76-4.4L12 5.27l4.24 4.38C17.38 10.77 17.99 12 18 14z",
  tr: "m12.87 15.07-2.54-2.51.03-.03A17.5 17.5 0 0 0 14.07 6H17V4h-7V2H8v2H1v2h11.17C11.5 7.92 10.44 9.75 9 11.35 8.07 10.32 7.3 9.19 6.69 8h-2c.73 1.63 1.73 3.17 2.98 4.56l-5.09 5.02L4 19l5-5 3.11 3.11zM18.5 10h-2L12 22h2l1.12-3h4.75L21 22h2zm-2.62 7 1.62-4.33L19.12 17z",
  from: "M12 3v10.55A4 4 0 1 0 14 17V7h4V3z",
  to: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20m6.93 6h-2.95a15.7 15.7 0 0 0-1.38-3.56A8 8 0 0 1 18.93 8M12 4.04c.83 1.2 1.48 2.53 1.91 3.96h-3.82c.43-1.43 1.08-2.76 1.91-3.96M4.26 14a8.2 8.2 0 0 1 0-4h3.38a16.5 16.5 0 0 0 0 4zm.82 2h2.95c.32 1.25.78 2.45 1.38 3.56A8 8 0 0 1 5.08 16m2.95-8H5.08a8 8 0 0 1 4.33-3.56A15.7 15.7 0 0 0 8.03 8M12 19.96c-.83-1.2-1.48-2.53-1.91-3.96h3.82c-.43 1.43-1.08 2.76-1.91 3.96M14.34 14H9.66a14.7 14.7 0 0 1 0-4h4.68a14.7 14.7 0 0 1 0 4m.25 5.56c.6-1.11 1.06-2.31 1.38-3.56h2.95a8 8 0 0 1-4.33 3.56M16.36 14a16.5 16.5 0 0 0 0-4h3.38a8.2 8.2 0 0 1 0 4z",
  shift: "M15 1H9v2h6zm-4 13h2V8h-2zm8.03-6.61 1.42-1.42c-.43-.51-.9-.99-1.41-1.41l-1.42 1.42A9 9 0 0 0 12 4a9 9 0 1 0 7.03 3.39M12 20a7 7 0 1 1 0-14 7 7 0 0 1 0 14",
  read: "M9 13a4 4 0 1 0 0-8 4 4 0 0 0 0 8m0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4m7.76-9.64-1.68 1.69a3.3 3.3 0 0 1 0 3.89l1.68 1.69c2.02-2.02 2.02-5.07 0-7.27M20.07 2l-1.63 1.63c2.77 3.02 2.77 7.56 0 10.74L20.07 16c3.9-3.89 3.91-9.95 0-14",
  voice: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8m0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4",
  pitch: "M7 18h2V6H7zm4 4h2V2h-2zm-8-8h2v-4H3zm12 4h2V6h-2zm4-8v4h2v-4z",
  rate: "m20.38 8.57-1.23 1.85a8 8 0 0 1-.22 7.58H5.07A8 8 0 0 1 15.58 6.85l1.85-1.23A10 10 0 0 0 3.35 19a2 2 0 0 0 1.72 1h13.85a2 2 0 0 0 1.74-1 10 10 0 0 0-.27-10.44zm-9.79 6.84a2 2 0 0 0 2.83 0l5.66-8.49-8.49 5.66a2 2 0 0 0 0 2.83",
  vol: "M3 9v6h4l5 5V4L7 9zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02M14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77",
  dim: "M18.5 12A4.5 4.5 0 0 0 16 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02M5 9v6h4l5 5V4L9 9z",
  when: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20m0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16m.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z",
  sample: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20m-2 14.5v-9l6 4.5z",
  share: "M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11A2.99 2.99 0 0 0 21 5a3 3 0 1 0-5.91.7L8.04 9.81A2.99 2.99 0 0 0 3 12a3 3 0 0 0 5.04 2.19l7.12 4.16c-.05.21-.08.43-.08.65a2.92 2.92 0 1 0 2.92-2.92",
  send: "M2.01 21 23 12 2.01 3 2 10l15 2-15 2z",
  get: "M19 9h-4V3H9v6H5l7 7zM5 18v2h14v-2z",
};
const svg = (d) => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 24 24"); s.innerHTML = `<path d="${d}"/>`; return s; };
for (const el of document.querySelectorAll("[data-i]")) el.prepend(svg(ICONS[el.dataset.i]));

// ---------- плеер: наверху — установленные (открыть), играющий подсвечен; не установленные — в настройках (Google Play) ----------
const BROWSER_PLAYERS = [["ytm", "YouTube Music"], ["spotify", "Spotify"], ["apple", "Apple Music"], ["tidal", "Tidal"], ["qobuz", "Qobuz"], ["deezer", "Deezer"], ["amazon", "Amazon Music"]];
let playersSig = "";
function renderPlayers() {
  let list;
  try { list = JSON.parse(rm.call("players") || "null"); } catch { list = null; }
  list ||= BROWSER_PLAYERS.map(([id, name]) => ({ id, name, on: true, now: id === "ytm" && !!song.st?.title }));
  const sig = JSON.stringify(list.map((p) => [p.id, p.on, p.now]));
  if (sig === playersSig) return;
  playersSig = sig;
  const now = list.find((p) => p.now);
  $("player-img").hidden = !now?.icon;
  $("player-svg").style.display = now?.icon ? "none" : "";
  if (now?.icon) $("player-img").src = now.icon;
  const tiles = (some) => some.map((p) => {
    const b = document.createElement("button");
    b.className = "tile" + (p.now ? " on" : "") + (p.on ? "" : " get");
    const pic = p.icon ? Object.assign(document.createElement("img"), { src: p.icon, alt: "" }) : svg(ICONS.from);
    const name = document.createElement("span");
    name.textContent = p.name;
    b.append(pic, name);
    b.onclick = () => { closeSheets(); rm.call("openPlayer", p.id); };
    return b;
  });
  const have = list.filter((p) => p.on), get = list.filter((p) => !p.on);
  $("idle-players").replaceChildren(...tiles(have));
  $("sheet-players").replaceChildren(...tiles(have));
  $("get-players").replaceChildren(...tiles(get));
  $("get-sec").hidden = !get.length;
}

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
// меню — на весь экран, одно за раз
function closeSheets() {
  for (const id of ["sheet", "player-sheet"]) $(id).hidden = true;
  $("settings-btn").classList.remove("on");
  $("player-btn").classList.remove("on");
}
function openSheet(id, btn) {
  const was = !$(id).hidden;
  closeSheets();
  if (was) return;
  $(id).hidden = false;
  $(btn).classList.add("on");
}
$("settings-btn").onclick = () => openSheet("sheet", "settings-btn");
$("player-btn").onclick = () => { playersSig = ""; renderPlayers(); openSheet("player-sheet", "player-btn"); };
for (const b of document.querySelectorAll("[data-close]")) b.onclick = closeSheets;
$("play").onclick = () => rm.control("toggle");
$("next").onclick = () => rm.control("next");
$("prev").onclick = () => rm.control("prev");
// −10 / +10 секунд — только здесь, в окне с текстом
const jump = (s) => { const st = song.st || {}; rm.control("seek", Math.max(0, Math.min(rm.position(st) + s * 1000, st.duration || Infinity))); };
$("back10").onclick = () => jump(-10);
$("fwd10").onclick = () => jump(10);
$("minus").onclick = minus;
$("access").onclick = () => rm.call("openAccess");
// нотка: окно уходит, нотка и текст — поверх рабочего стола
$("overlay").onclick = () => {
  if (!rm.isApp) return toast("Нотка поверх экрана — в приложении на телефоне");
  rm.call("toDesktop");
};
$("track").onclick = (e) => {
  const r = $("track").getBoundingClientRect();
  const d = song.st?.duration || 0;
  if (d) rm.control("seek", ((e.clientX - r.left) / r.width) * d);
};
// вернулся в приложение (выдал разрешение, включил песню) — обновить
document.addEventListener("visibilitychange", () => { if (!document.hidden) { song.st = rm.state(); playersSig = ""; render(); } });

render();
requestAnimationFrame(tick);
