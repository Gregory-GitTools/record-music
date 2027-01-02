// Окно приложения: что играет, весь текст песни караоке с переводом, кнопки плеера, −1 и настройки текста
import * as rm from "./bridge.js";
import { createSong } from "./song.js";
import { createPlaylist, progress, lists, saveList, dropList } from "./playlist.js";
import { createLibQueue, playList } from "./libqueue.js";
import * as lib from "./library.js";
import { songOf } from "./lyrics.js";
import { lineEl, paint } from "./karaoke.js";
import { langName } from "./translate/translate.js";
import { piperVoices, phoneVoices, voiceId, sample, createVoice, toLoad } from "./voice.js";
import { packExport, packImport } from "./files.js";

const $ = (id) => document.getElementById(id);
// языки, для которых есть перевод (пары через английский на сайте моделей Atlas)
const FROM = ["en", "ru", "et", "es", "fr", "it", "pt", "hr", "bs", "hu", "el", "vi", "ja", "ar"];
// на какие языки переводить: пары через английский есть для всех языков песни
const TO = ["ru", "en", "et", "it", "es", "fr", "pt", "el", "hu", "hr", "bs", "vi", "ja", "ar"];

// переводит окно приложения, только пока нет текста поверх экрана (переводит он — двум движкам тесно в памяти)
const song = createSong({ canTranslate: () => !rm.call("overlayOn"), onChange: render });
// голос перевода из окна приложения — пока нет текста поверх экрана (есть — реплики даёт он, даже спрятанный)
// плейлист качает окно приложения, пока нет текста поверх экрана (качает он)
createPlaylist(song, () => !rm.call("overlayOn"));
// библиотека по списку — тоже
const libq = createLibQueue(() => !rm.call("overlayOn"));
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
  $("play-icon").setAttribute("d", st.playing ? "M8 5v14M16 5v14" : "M8 5v14l11-7z");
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
      // строка — в середину окна слов; не scrollIntoView: в WebView он двигает и открытые настройки
      if (rows[i]) {
        const L = $("lyrics"), r = rows[i].getBoundingClientRect(), lr = L.getBoundingClientRect();
        L.scrollTo({ top: L.scrollTop + r.top - lr.top - (L.clientHeight - r.height) / 2, behavior: "smooth" });
      }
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
  // колокольчик: предупреждение есть — колокольчик, убрано — зачёркнутый
  $("quiet").replaceChildren(svg(ICONS[rm.call("quietOn") ? "quiet" : "bell"]));
  const shade = rm.shadeLevel(s.shade);
  for (const b of $("shade").children) b.classList.toggle("on", +b.dataset.shade === shade);
  $("size").textContent = s.size;
  $("bubble").textContent = s.bubble;
  const sh = song.shift();
  $("shift").textContent = `${sh > 0 ? "+" : ""}${sh.toLocaleString("ru")} с`;
  $("to").value = s.tr ? s.to : "";
  const manual = song.key && s.from[song.key];
  $("from").options[0].text = song.from && !manual ? `Свой: ${langName(song.from)}` : "Свой";
  $("from").value = manual || "auto";
  const v = voiceSet();
  $("von").checked = v.on;
  $("voice-sec").classList.toggle("off", !v.on);
  $("dim").checked = v.dim;
  $("when").checked = v.when !== "start";
  const num = (x) => x.toLocaleString("ru", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  $("pitch").textContent = num(v.pitch);
  $("rate").textContent = num(v.rate);
  $("vol").textContent = `${Math.round(v.volume * 100)}%`;
  voiceList();
  syncPicks();
}

// ---------- голос перевода ----------
const voiceSet = () => ({ ...rm.DEFAULTS.voice, ...song.set.voice });
const setVoice = (patch) => rm.setSettings({ voice: { ...voiceSet(), ...patch } });
const clamp = (x, a, b) => Math.round(Math.min(b, Math.max(a, x)) * 10) / 10;

// голос — свой для каждого языка: окно «Языки», в нём языки группами (сверху — язык голоса сейчас), под ними голоса
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const sayLang = () => song.sayLang || song.set.to;
function voicesOf(lang) {
  const phone = phoneVoices(lang), own = piperVoices(lang), groups = [];
  if (phone === null || phone.length) groups.push({ label: "Телефон", items: [{ id: "tts:", name: "Обычный" }, ...(phone || [])] });
  if (own.length) groups.push({ label: lang === "ru" ? "Свои" : "Свой", items: own });
  return groups;
}
const voiceName = (lang) => voicesOf(lang).flatMap((g) => g.items).find((x) => x.id === voiceId(song.set, lang))?.name || "Обычный";
function voiceList() {
  const lang = sayLang();
  $("voice-btn").firstChild.textContent = `${cap(langName(lang))} - ${voiceName(lang)}`;
  if (!$("langs").hidden) markLangs();
}
// группы открываются свернутыми (окно «Языки», группы библиотеки); справа вверху — развернуть / свернуть все
const langFold = {};
function foldLang(sec, closed) {
  langFold[sec.dataset.lang] = closed;
  sec.querySelector(".sec").classList.toggle("closed", closed);
  sec.querySelector(".fold").classList.toggle("closed", closed);
  const all = [...$("langs-list").children];
  $("langs-fold").classList.toggle("closed", all.every((x) => langFold[x.dataset.lang]));
}
function drawLangs() {
  const cur = sayLang();
  const rest = [...new Set([...TO, ...FROM])].filter((c) => c !== cur).sort((a, b) => langName(a).localeCompare(langName(b), "ru"));
  const secs = [];
  for (const lang of [cur, ...rest]) {
    const groups = voicesOf(lang);
    if (!groups.length) continue; // у этого языка голосов нет
    const sec = document.createElement("div");
    sec.dataset.lang = lang;
    const head = document.createElement("div");
    head.className = "sheet-sub";
    const fold = document.createElement("button");
    fold.className = "fold";
    fold.append(svg("M5 8h14l-7 9z"));
    head.append(fold, Object.assign(document.createElement("span"), { textContent: cap(langName(lang)) }));
    head.onclick = () => foldLang(sec, !langFold[lang]);
    const body = document.createElement("div");
    body.className = "sec lang-voices";
    for (const g of groups) {
      body.append(Object.assign(document.createElement("div"), { className: "pick-group", textContent: g.label }));
      for (const x of g.items) {
        const it = document.createElement("button");
        it.className = "pick-item";
        it.dataset.id = x.id;
        // справа, у края — сколько скачать (свой голос ещё не на телефоне) или сколько уже скачано
        const size = document.createElement("i");
        it.append(Object.assign(document.createElement("span"), { textContent: x.name }), size);
        it.onclick = () => pickVoice(lang, x.id, size);
        body.append(it);
      }
    }
    sec.append(head, body);
    secs.push(sec);
  }
  $("langs-list").replaceChildren(...secs);
  for (const sec of secs) foldLang(sec, true);
  markLangs();
  sizes();
}
// сколько скачать своим голосам: скачали один — у остальных меньше (движок общий)
function sizes() {
  for (const it of $("langs-list").querySelectorAll('.pick-item[data-id^="piper:"]')) {
    toLoad(it.dataset.id.slice(6)).then((mb) => { const i = it.lastChild; if (!/%$/.test(i.textContent)) i.textContent = mb ? `${mb} МБ` : ""; });
  }
}
// голос выбран — сразу звучит (свой — сначала скачивается, проценты — справа у голоса)
async function pickVoice(lang, id, size) {
  const s = setVoice({ by: { ...voiceSet().by, [lang]: id } });
  if (!rm.isApp) return toast("Голос — в приложении на телефоне");
  try {
    await sample(s, (t, f) => { size.textContent = f == null ? "" : `${Math.round(f * 100)}%`; }, lang);
    size.textContent = "";
  } catch (e) { size.textContent = ""; toast(`Голос не загрузился: ${e.message}`); }
  sizes();
}
// выбранный голос каждого языка — белым
function markLangs() {
  for (const sec of $("langs-list").children) {
    const id = voiceId(song.set, sec.dataset.lang);
    for (const it of sec.querySelectorAll(".pick-item")) it.classList.toggle("on", it.dataset.id === id);
  }
}
$("voice-btn").onclick = () => { closePick(); $("langs").hidden = false; drawLangs(); };
$("langs-fold").onclick = () => {
  const secs = [...$("langs-list").children], closed = !secs.every((x) => langFold[x.dataset.lang]);
  for (const sec of secs) foldLang(sec, closed);
};
// скачанные голоса и переводы: где лежат; выгрузить / загрузить одним файлом (files.js, MainActivity pack…)
$("langs-where").textContent = rm.isApp ? "/data/data/io.github.gregorygittools.recordmusic/app_webview/Default/Service Worker/CacheStorage" : "Браузер: Cache Storage";
$("pack-out").onclick = () => (rm.isApp ? rm.call("packSave", "record-music-voices.rmpack") : toast("Файл — в приложении на телефоне"));
$("pack-in").onclick = () => (rm.isApp ? rm.call("packOpen") : toast("Файл — в приложении на телефоне"));
rm.on("file", async (f) => {
  if (!f?.pack) return;
  try {
    if (f.pack === "write") {
      const n = await packExport((b) => rm.call("packWrite", b), (x) => toast(`Выгружаю голоса и переводы — ${Math.round(x * 100)}%`));
      toast(`Выгружено файлов: ${n}`);
    } else {
      const n = await packImport((max) => rm.call("packRead", max), (k) => toast(`Загружаю голоса и переводы — файл ${k}`));
      toast(`Загружено файлов: ${n}`);
      sizes();
    }
  } catch (e) { toast(`Файл: ${e.message}`); }
  finally { rm.call("packClose"); }
});
rm.on("voices", () => { voiceList(); if (!$("langs").hidden) drawLangs(); });

$("von").onchange = () => {
  const on = $("von").checked;
  setVoice({ on });
  // реплики голосу даёт текст поверх экрана — он нужен включённым (сам текст можно спрятать)
  if (on && rm.isApp && !rm.call("overlayOn")) { rm.call("overlay", true); setTimeout(render, 400); }
};
$("dim").onchange = () => setVoice({ dim: $("dim").checked });
// «Перевод в паузу»: галочка — в паузы, снята — сразу, как строка началась
$("when").onchange = () => setVoice({ when: $("when").checked ? "pause" : "start" });
$("pitch-minus").onclick = () => setVoice({ pitch: clamp(voiceSet().pitch - 0.1, 0.5, 2) });
$("pitch-plus").onclick = () => setVoice({ pitch: clamp(voiceSet().pitch + 0.1, 0.5, 2) });
$("rate-minus").onclick = () => setVoice({ rate: clamp(voiceSet().rate - 0.1, 0.5, 2) });
$("rate-plus").onclick = () => setVoice({ rate: clamp(voiceSet().rate + 0.1, 0.5, 2) });
// громкость голоса — от 1 % («бубнит» под музыку): внизу шаги мельче
// выше 100 % — усиление (Voice.java): песня бывает громкой
const VOLUMES = [0.01, 0.02, 0.03, 0.05, 0.07, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3];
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
  try { await sample(song.set, (t) => { $("voice-state").textContent = t; }, song.sayLang || song.set.to); }
  catch (e) { $("voice-state").textContent = `Голос не загрузился: ${e.message}`; }
};

function perSong(field, value) {
  if (!song.key) return;
  const all = { ...song.set[field] };
  if (value === null || value === 0) delete all[song.key]; else all[song.key] = value;
  rm.setSettings({ [field]: all });
}

$("from").replaceChildren(new Option("Свой", "auto"), ...FROM.map((c) => new Option(langName(c), c)));
// перевод: «Свой» — без перевода, голос читает строки песни на её языке (так же — если выбран язык песни);
// «Нет» — без перевода и без голоса; язык — перевод на него
$("to").replaceChildren(new Option("Свой", "self"), new Option("Нет", ""), ...TO.map((c) => new Option(langName(c), c)));
$("from").onchange = () => perSong("from", $("from").value === "auto" ? null : $("from").value);
$("to").onchange = () => rm.setSettings($("to").value ? { tr: true, to: $("to").value } : { tr: false });
$("show").onchange = () => rm.setSettings({ show: $("show").checked });
// свернуть / развернуть раздел настроек — помнится на этом устройстве
const folded = (() => { try { return JSON.parse(localStorage.getItem("rm-fold")) || {}; } catch { return {}; } })();
const folds = [...document.querySelectorAll("[data-fold]")];
function setFold(b, closed) {
  folded[b.dataset.fold] = closed;
  $(b.dataset.fold).classList.toggle("closed", closed);
  b.classList.toggle("closed", closed);
  // справа в заголовке — свернуть все; все свёрнуты — развернуть все
  $("fold-all").classList.toggle("closed", folds.every((f) => folded[f.dataset.fold]));
  localStorage.setItem("rm-fold", JSON.stringify(folded));
}
for (const b of folds) {
  setFold(b, !!folded[b.dataset.fold]);
  b.parentElement.onclick = (e) => { if (!e.target.closest("label")) setFold(b, !folded[b.dataset.fold]); };
}
$("fold-all").onclick = () => { const closed = !folds.every((f) => folded[f.dataset.fold]); for (const b of folds) setFold(b, closed); };
$("quiet").onclick = () => rm.call("openQuiet");
$("spot").onchange = () => rm.setSettings({ spot: $("spot").value });
// подложка — 5 оттенков; нажали выбранный ещё раз — подложки нет
for (const b of $("shade").children) b.onclick = () => rm.setSettings({ shade: rm.shadeLevel(song.set.shade) === +b.dataset.shade ? 0 : +b.dataset.shade });
// по умолчанию — вторым нажатием; своё у песен (сдвиг, язык оригинала) и −1 остаются
let resetArm = 0;
$("reset").onclick = () => {
  if (Date.now() > resetArm) {
    resetArm = Date.now() + 4000;
    $("reset").classList.add("on");
    toast("Ещё раз — все настройки по умолчанию");
    setTimeout(() => $("reset").classList.remove("on"), 4000);
    return;
  }
  resetArm = 0; $("reset").classList.remove("on");
  const { pin, shift, from, ...rest } = rm.DEFAULTS;
  rm.setSettings(structuredClone(rest));
  toast("Настройки — по умолчанию");
};
$("bubble-minus").onclick = () => rm.setSettings({ bubble: Math.max(40, song.set.bubble - 4) });
$("bubble-plus").onclick = () => rm.setSettings({ bubble: Math.min(120, song.set.bubble + 4) });
$("size-minus").onclick = () => rm.setSettings({ size: Math.max(14, song.set.size - 2) });
$("size-plus").onclick = () => rm.setSettings({ size: Math.min(48, song.set.size + 2) });
$("shift-minus").onclick = () => perSong("shift", Math.round((song.shift() - 0.5) * 10) / 10);
$("shift-plus").onclick = () => perSong("shift", Math.round((song.shift() + 0.5) * 10) / 10);

// ---------- значки строк настроек (data-i) ----------
const ICONS = {
  app: "M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2M12 6.5v7M9 10.5l3 3 3-3M10.5 18.5h3",
  text: "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2M6 11h3M12 11h6M6 15h9M18 15h.5",
  overlay: "M3 4h18v16H3zM11 8h7v5h-7z",
  size: "M10 5h10M15 5v14M3 11h7M6.5 11v8",
  place: "M4 12h16M12 2v6M9 5l3 3 3-3M12 22v-6M9 19l3-3 3 3",
  bell: "M18 16v-5a6 6 0 0 0-12 0v5l-2 2h16zM10 21h4",
  quiet: "M18 16v-5a6 6 0 0 0-12 0v5l-2 2h16zM10 21h4M3 3l18 18",
  shade: "M12 3 6.6 9.2a7 7 0 1 0 10.8 0z",
  tr: "M3 5h10M8 3v2M11 5c-1 4-3.5 7.5-7 10M6 9c1.5 3 3.5 5 6 6.5M13 21l4-10 4 10M14.5 17.5h5",
  from: "M12 17V4h5M12 17a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  to: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9M12 3c-2.5 2.5-3.8 5.5-3.8 9s1.3 6.5 3.8 9",
  shift: "M12 6a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15M12 10v4M9.5 2.5h5M18 6.5l1.5-1.5",
  read: "M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M2 21c0-3.5 3-6 7-6s7 2.5 7 6M17 6a4 4 0 0 1 0 5M19.5 3.5a8 8 0 0 1 0 10",
  voice: "M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4 21c0-4 3.5-7 8-7s8 3 8 7",
  pitch: "M4 10v4M8 7v10M12 3v18M16 7v10M20 10v4",
  rate: "M3.8 18a9 9 0 1 1 16.4 0zM12 14l4.5-4.5",
  vol: "M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6M18.5 6a8 8 0 0 1 0 12",
  dim: "M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6",
  when: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2",
  sample: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M10 8.5v7l5.5-3.5z",
  share: "M18 2.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M6 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M18 16.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M8.2 10.8l7.6-4.1M8.2 13.2l7.6 4.1",
  send: "M3 20l18-8L3 4l2.5 8zM5.5 12H12",
  player: "M9 3h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2M3 7v12a2 2 0 0 0 2 2h12M15 6v6.5M15 6h2.5M15 12.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0",
  minus: "M6 12h12",
  plus: "M6 12h12M12 6v12",
  lib: "M4 4h4v16H4zM10 4h4v16h-4zM16.5 4.5l3.5-.9 3 15.5-3.5.9z",
  songs: "M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0M20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  list: "M3 6h12M3 11h12M3 16h7M17 17V6h4M17 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
  out: "M12 15V3M7.5 7.5 12 3l4.5 4.5M4 14v6h16v-6",
  in: "M12 3v12M7.5 10.5 12 15l4.5-4.5M4 14v6h16v-6",
  down: "M12 3v12M7.5 10.5 12 15l4.5-4.5M5 20h14",
  trash: "M4 6h16M9 6V4h6v2M6 6l1 14h10l1-14M10 10v6M14 10v6",
  link: "M10 14a4.5 4.5 0 0 0 6.4 0l3.3-3.3a4.5 4.5 0 0 0-6.4-6.4L12 5.6M14 10a4.5 4.5 0 0 0-6.4 0l-3.3 3.3a4.5 4.5 0 0 0 6.4 6.4l1.3-1.3",
  db: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3v12c0 1.7-3.6 3-8 3s-8-1.3-8-3zM4 6c0 1.7 3.6 3 8 3s8-1.3 8-3M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  group: "M4 4h6v6H4zM14 5h6M14 9h4M4 14h6v6H4zM14 15h6M14 19h4",
  book: "M12 6.5C10 5 7 4.5 3.5 5v14c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V5C17 4.5 14 5 12 6.5zM12 6.5v14",
  info: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 11v6M12 7.5v.5",
  chev: "M7 10l5 5 5-5",
  bubble: "M11 16.5V4h6v3.5h-6M11 16.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M15 20h6",
  again: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
};
const svg = (d) => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 24 24"); s.innerHTML = `<path d="${d}"/>`; return s; };
for (const el of document.querySelectorAll("[data-i]")) el.prepend(svg(ICONS[el.dataset.i]));
// − и + у чисел — линиями, как все значки
for (const b of document.querySelectorAll(".step .btn")) b.append(svg(ICONS[b.id.endsWith("-minus") ? "minus" : "plus"]));

// −/+ : удержание — повторяет, свайп по числу — вправо больше, влево меньше (правило «Стиль кнопок»)
for (const st of document.querySelectorAll(".step")) {
  const [minusB, plusB] = st.querySelectorAll(".btn"), num = st.querySelector("b");
  for (const b of [minusB, plusB]) {
    let wait = 0, again = 0, held = false;
    const stop = () => { clearTimeout(wait); clearInterval(again); };
    b.addEventListener("pointerdown", () => { held = false; stop(); wait = setTimeout(() => { held = true; again = setInterval(() => b.onclick?.(), 110); }, 450); });
    for (const e of ["pointerup", "pointercancel", "pointerleave"]) b.addEventListener(e, stop);
    // после удержания отпустили — лишнего шага нет
    b.addEventListener("click", (e) => { if (held) { held = false; e.stopImmediatePropagation(); } }, true);
  }
  let x0 = null;
  num.addEventListener("pointerdown", (e) => { x0 = e.clientX; try { num.setPointerCapture(e.pointerId); } catch { /* палец уже отпущен */ } });
  num.addEventListener("pointermove", (e) => {
    if (x0 === null) return;
    for (let d = e.clientX - x0; Math.abs(d) >= 24; d = e.clientX - x0) {
      x0 += Math.sign(d) * 24; // шаг — на каждые 24 px
      (d > 0 ? plusB : minusB).onclick?.();
    }
  });
  for (const e of ["pointerup", "pointercancel"]) num.addEventListener(e, () => { x0 = null; });
}

// списки: свои, цветом меню, все одной ширины — до левого края «−»; выбранное — белым (правило «Стиль кнопок»)
const picks = [];
for (const sel of document.querySelectorAll(".opt select")) {
  const b = document.createElement("button");
  b.className = "pick";
  b.append(document.createElement("span"), svg(ICONS.chev));
  sel.after(b);
  sel.hidden = true;
  b.onclick = (e) => { e.stopPropagation(); openPick(sel, b); };
  picks.push([sel, b]);
}
function syncPicks() { for (const [sel, b] of picks) b.firstChild.textContent = sel.selectedOptions[0]?.text || ""; }
function openPick(sel, b) {
  const was = $("pick-menu");
  was?.remove();
  if (was?.dataset.for === sel.id) return;
  const m = document.createElement("div");
  m.id = "pick-menu";
  m.className = "pick-menu";
  m.dataset.for = sel.id;
  for (const el of sel.children) {
    const group = el.tagName === "OPTGROUP";
    if (group) m.append(Object.assign(document.createElement("div"), { className: "pick-group", textContent: el.label }));
    for (const o of group ? [...el.children] : [el]) {
      const it = document.createElement("button");
      it.className = "pick-item" + (o.value === sel.value ? " on" : "");
      it.textContent = o.text;
      it.onclick = (e) => { e.stopPropagation(); m.remove(); sel.value = o.value; syncPicks(); sel.dispatchEvent(new Event("change")); };
      m.append(it);
    }
  }
  document.body.append(m);
  // под кнопкой, а не хватает места внизу — над ней; ширина — как у кнопки
  // в полтора раза шире кнопки, правым краем по ней
  const r = b.getBoundingClientRect(), w = Math.min(innerWidth - 16, r.width * 1.5);
  Object.assign(m.style, { width: w + "px", left: Math.max(8, r.right - w) + "px" });
  const h = Math.min(m.scrollHeight, innerHeight * 0.6);
  const top = r.bottom + h + 8 < innerHeight ? r.bottom + 2 : Math.max(8, r.top - h - 2);
  Object.assign(m.style, { maxHeight: h + "px", top: top + "px" });
  const on = m.querySelector(".on");
  if (on) m.scrollTop = on.offsetTop - (h - on.offsetHeight) / 2;
}
function closePick() { $("pick-menu")?.remove(); }
document.addEventListener("pointerdown", (e) => { if (!e.target.closest(".pick-menu, .pick")) closePick(); });
$("sheet").addEventListener("scroll", closePick);

// ---------- библиотека: песни на телефоне (library.js) — сколько, плейлист, выгрузить / загрузить, удалить ----------
async function renderLib() {
  const all = (await lib.list()).filter((s) => s.found && !s.found.none);
  all.sort((a, b) => (a.artist + a.title).localeCompare(b.artist + b.title));
  $("lib-count").textContent = all.length;
  const p = await progress();
  $("pl-row").classList.toggle("off", !p.all);
  $("pl-have").textContent = p.all ? `${p.have} из ${p.all}` : "";
  // плейлисты по ссылке: у скольких песен есть слова; обновить (список мог измениться) и убрать
  const rowsL = [];
  for (const l of lists()) {
    const n = await progress(l.tracks);
    const row = document.createElement("div");
    row.className = "lib-row";
    const name = document.createElement("span");
    name.textContent = l.name;
    name.append(Object.assign(document.createElement("i"), { textContent: ` · слова ${n.words} из ${n.all}` + (n.have < n.all ? ` · проверено ${n.have}` : "") }));
    const again = document.createElement("button");
    again.className = "btn small";
    again.append(svg(ICONS.again));
    again.onclick = () => rm.call("readLink", l.link);
    const del = document.createElement("button");
    del.className = "btn small";
    del.append(svg(ICONS.trash));
    del.onclick = () => { dropList(l.link); renderLib(); };
    row.append(name, again, del);
    rowsL.push(row);
  }
  $("pl-lists").replaceChildren(...rowsL);
  // место и объём: Cache Storage приложения (library.js), объём — сколько занимают записи
  const bytes = all.reduce((n, s) => n + JSON.stringify(s).length * 2, 0);
  $("lib-size").textContent = bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} КБ` : `${(bytes / 1048576).toFixed(1).replace(".", ",")} МБ`;
  $("lib-where").textContent = rm.isApp ? "/data/data/io.github.gregorygittools.recordmusic/app_webview/Default/Service Worker/CacheStorage" : "Браузер: Cache Storage";
  libAll = all;
  drawLib();
}

// список библиотеки: поиск по любому признаку (песня, исполнитель, альбом, плейлист, слова) и группы
let libAll = [], libGroup = localStorage.getItem("rm-lib-group") || "artist", libOpen = new Set(), libNames = [];
if (!["title", "artist", "album"].includes(libGroup)) libGroup = "artist";
$("lib-group").value = libGroup;
const titleOf = (s) => s.title || s.found.song?.title || "";
const artistOf = (s) => s.artist || s.found.song?.artist || "";
function drawLib() {
  const inLists = {};
  for (const l of lists()) for (const t of l.tracks) (inLists[lib.keyOf(t)] ??= []).push(l.name);
  const q = $("lib-q").value.trim().toLowerCase();
  const words = (s) => (s.found.lines ? s.found.lines.map((l) => l.text).join(" ") : s.found.plain || "");
  const shown = libAll.filter((s) => !q || [titleOf(s), artistOf(s), s.found.song?.album, ...(inLists[s.key] || []), words(s)].join(" ").toLowerCase().includes(q));
  // группа → песни; «Композиция» — без групп, по названию
  const groups = new Map();
  const sorted = libGroup === "title" ? [...shown].sort((a, b) => titleOf(a).localeCompare(titleOf(b))) : shown;
  for (const s of sorted) {
    const g = libGroup === "artist" ? artistOf(s) || "Исполнитель не известен" : libGroup === "album" ? s.found.song?.album || "Альбом не известен" : "";
    (groups.get(g) || groups.set(g, []).get(g)).push(s);
  }
  const out = [], order = [];
  libNames = [...groups.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b));
  for (const g of [...groups.keys()].sort((a, b) => a.localeCompare(b))) {
    const open = !g || !!q || libOpen.has(g);
    if (g) {
      // заголовок группы: количество — в столбике значка перевода, свернуть — в столбике урны
      const h = document.createElement("div");
      h.className = "lib-group";
      const fold = document.createElement("button");
      fold.className = "fold" + (open ? "" : " closed");
      fold.append(svg("M5 8h14l-7 9z"));
      h.append(Object.assign(document.createElement("span"), { textContent: g }), Object.assign(document.createElement("i"), { textContent: groups.get(g).length }), fold);
      h.onclick = () => { if (libOpen.has(g)) libOpen.delete(g); else libOpen.add(g); $("lib-list").style.minHeight = ""; drawLib(); };
      out.push(h);
    }
    for (const s of groups.get(g)) { order.push(s); if (open) out.push(libRow(s, order)); }
  }
  $("lib-list").replaceChildren(...out);
  $("lib-fold").classList.toggle("closed", !q && libNames.every((g) => !libOpen.has(g)));
  $("lib-fold").classList.toggle("off", !libNames.length || !!q);
}
// песня — две строки: «Композиция - Альбом», ниже исполнитель; справа значок перевода и урна.
// Касание — играет она и дальше по списку (libqueue.js)
function libRow(s, order) {
  const row = document.createElement("div");
  row.className = "lib-row";
  const name = document.createElement("span");
  const l1 = Object.assign(document.createElement("b"), { textContent: [titleOf(s), s.found.song?.album].filter(Boolean).join(" - ") });
  const l2 = Object.assign(document.createElement("i"), { textContent: [artistOf(s), s.own && "своя"].filter(Boolean).join(" · ") });
  name.append(l1, l2);
  name.onclick = () => {
    if (!rm.isApp) return toast("Включить — в приложении на телефоне");
    playList(order.slice(order.indexOf(s)).map((x) => ({ title: titleOf(x), artist: artistOf(x) })));
    toast(`Включаю «${titleOf(s)}»`);
  };
  const tr = document.createElement("span");
  tr.className = "lib-tr";
  if (Object.keys(s.tr || {}).length) tr.append(svg(ICONS.tr));
  const del = document.createElement("button");
  del.className = "btn small";
  del.append(svg(ICONS.trash));
  // удалённая строка оставляет место до закрытия настроек — кнопки ниже не прыгают под палец
  del.onclick = async () => { $("lib-list").style.minHeight = $("lib-list").offsetHeight + "px"; await lib.remove(s.key); rm.tell({ what: "library" }); };
  row.append(name, tr, del);
  return row;
}
$("lib-q").oninput = () => { $("lib-list").style.minHeight = ""; drawLib(); findUp(); };
$("lib-q-clear").onclick = () => { $("lib-q").value = ""; $("lib-q").oninput(); };
$("lib-fold").onclick = (e) => {
  e.stopPropagation();
  if (libNames.every((g) => libOpen.has(g))) libOpen.clear(); else libNames.forEach((g) => libOpen.add(g));
  $("lib-list").style.minHeight = "";
  drawLib();
};
// поиск — под заголовок настроек: найденное видно над клавиатурой
function findUp() {
  if (document.activeElement !== $("lib-q")) return;
  const sh = $("sheet"), top = sh.querySelector(".sheet-head").getBoundingClientRect().bottom;
  $("lib-list").style.minHeight = sh.clientHeight + "px";
  sh.scrollTop += $("lib-q").parentElement.getBoundingClientRect().top - top;
}
$("lib-q").addEventListener("focus", () => setTimeout(findUp, 50));
visualViewport?.addEventListener("resize", findUp);
$("lib-group").onchange = () => { libGroup = $("lib-group").value; localStorage.setItem("rm-lib-group", libGroup); $("lib-list").style.minHeight = ""; drawLib(); };
const libDone = () => { rm.tell({ what: "library" }); };
$("lib-out").onclick = async () => {
  if (!rm.isApp) return toast("Файл — в приложении на телефоне");
  rm.call("saveFile", "record-music-library.json", await lib.exportText());
};
$("lib-in").onclick = () => (rm.isApp ? rm.call("openFile") : toast("Файл — в приложении на телефоне"));
$("pl-get").onclick = () => { rm.tell({ what: "playlist" }); toast("Скачиваю плейлист"); };
// ссылка на плейлист: «Поделиться» в YouTube Music / Spotify → Record Music, или скопировать и «Вставить»
$("pl-paste").onclick = () => {
  if (!rm.isApp) return toast("Плейлист — в приложении на телефоне");
  if (!rm.call("pasteLink")) toast("В буфере нет ссылки на плейлист YouTube Music или Spotify");
};
function onLink(m) {
  if (m?.state === "load") return toast("Читаю плейлист…");
  if (m?.error) return toast(`Плейлист: ${m.error}`);
  if (!m?.tracks) return;
  saveList({ link: m.link, name: m.name, tracks: m.tracks });
  toast(`«${m.name}»: ${m.tracks.length} песен — скачиваю слова`);
  rm.tell({ what: "playlist" });
  if (!$("sheet").hidden) renderLib();
}
rm.on("link", onLink);
window.rmLinkReady = true;
try { const p = rm.call("takeLink"); if (p) onLink(JSON.parse(p)); } catch { /* браузер */ }
// удалить всю библиотеку — вторым нажатием на урну в строке «Данные»
let clearArm = 0;
$("lib-clear").onclick = async () => {
  if (Date.now() > clearArm) {
    clearArm = Date.now() + 4000;
    $("lib-clear").classList.add("on");
    toast("Ещё раз — удалить всю библиотеку");
    setTimeout(() => $("lib-clear").classList.remove("on"), 4000);
    return;
  }
  clearArm = 0; $("lib-clear").classList.remove("on");
  await lib.clear(); libDone();
};
rm.on("file", async (f) => {
  if (f?.error) return toast(`Файл: ${f.error}`);
  if (f?.saved) return toast("Библиотека выгружена");
  if (f?.text != null) {
    try { const n = await lib.importText(f.text); toast(`Загружено песен: ${n}`); libDone(); }
    catch { toast("Это не файл библиотеки"); }
  }
});
rm.on("tell", (m) => { if (m?.what === "library") { song.refind(); renderLib(); } });
rm.on("tell", (m) => { if (m?.what === "stored" && !$("sheet").hidden) renderLib(); });
rm.on("queue", () => { if (!$("sheet").hidden) renderLib(); });

// ---------- плеер: наверху — установленные (открыть), играющий подсвечен; в настройках — и не установленные (Google Play) ----------
const BROWSER_PLAYERS = [["ytm", "YouTube Music"], ["spotify", "Spotify"], ["apple", "Apple Music"], ["tidal", "Tidal"], ["qobuz", "Qobuz"], ["deezer", "Deezer"], ["amazon", "Amazon Music"], ["n7", "n7player"]];
let playersSig = "";
// кнопка плеера в заголовке
const BRAND = {
  ytm: {
    line: "M12 1.5a10.5 10.5 0 1 0 0 21 10.5 10.5 0 0 0 0-21M12 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12M10.5 9.5v5l4-2.5z",
    full: `<circle cx="12" cy="12" r="12" style="fill:#f00;stroke:none"/><circle cx="12" cy="12" r="6.6" style="fill:none;stroke:#fff;stroke-width:1.3"/><path d="M10 9.2v5.6l4.8-2.8z" style="fill:#fff;stroke:none"/>`,
  },
  spotify: {
    line: "M12 1.5a10.5 10.5 0 1 0 0 21 10.5 10.5 0 0 0 0-21M6.5 9.3c3.8-1.2 8-.9 11.2 1M7.2 12.5c3.1-.9 6.3-.6 9 .9M7.8 15.5c2.5-.6 4.9-.4 7 .7",
    full: `<circle cx="12" cy="12" r="12" style="fill:#1ed760;stroke:none"/><path d="M6.5 9.3c3.8-1.2 8-.9 11.2 1" style="fill:none;stroke:#000;stroke-width:1.8"/><path d="M7.2 12.5c3.1-.9 6.3-.6 9 .9" style="fill:none;stroke:#000;stroke-width:1.5"/><path d="M7.8 15.5c2.5-.6 4.9-.4 7 .7" style="fill:none;stroke:#000;stroke-width:1.2"/>`,
  },
};
function head(p) {
  const b = document.createElement("button");
  b.className = "btn pl" + (p.now ? " now" : "");
  const brand = BRAND[p.id];
  if (p.now && brand) { const s = svg(""); s.innerHTML = brand.full; b.append(s); }
  else if (p.now && p.icon) b.append(Object.assign(document.createElement("img"), { src: p.icon, alt: "" }));
  else if (brand || !p.icon) b.append(svg(brand?.line || ICONS.from));
  else b.append(Object.assign(document.createElement("img"), { src: p.icon, alt: "" })); // свой значок приглушён — одинаковых ноток нет
  b.onclick = () => rm.call("openPlayer", p.id);
  return b;
}
function renderPlayers() {
  let list;
  try { list = JSON.parse(rm.call("players") || "null"); } catch { list = null; }
  list ||= BROWSER_PLAYERS.map(([id, name], i) => ({ id, name, on: i < 2, now: id === "ytm" && !!song.st?.title }));
  const sig = JSON.stringify(list.map((p) => [p.id, p.on, p.now]));
  if (sig === playersSig) return;
  playersSig = sig;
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
  $("heads").replaceChildren(...have.map(head));
  // в настройках — все: установленные (открыть), за ними не установленные (Google Play)
  $("get-players").replaceChildren(...tiles([...have, ...get]));
}

// ---------- обновление приложения (Updater.java: выпуски на GitHub) ----------
function renderUpdate(u) {
  if (!u?.now) return;
  $("upd").hidden = false;
  $("app-ver").textContent = u.now;
  const pct = u.size ? Math.round((u.got / u.size) * 100) : 0;
  $("upd").textContent = {
    new: `Установить ${u.ver}`, load: `Скачиваю ${pct}%`, install: "Устанавливаю…", error: u.error || "Ошибка",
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
  closePick();
  for (const el of document.querySelectorAll(".sheet")) el.hidden = true;
  $("settings-btn").classList.remove("on");
}
function openSheet(id, btn) {
  const was = !$(id).hidden;
  closeSheets();
  if (was) return;
  $(id).hidden = false;
  $(btn).classList.add("on");
}
$("settings-btn").onclick = () => { openSheet("sheet", "settings-btn"); $("lib-list").style.minHeight = ""; libOpen.clear(); if (!$("sheet").hidden) renderLib(); };
for (const b of document.querySelectorAll("[data-close]")) b.onclick = closeSheets;
// описание и установка — поверх настроек; крестик — обратно в настройки
const page = (id) => { closePick(); $(id).hidden = false; };
$("about-btn").onclick = () => page("about");
$("howto-btn").onclick = () => page("howto");
for (const b of document.querySelectorAll("[data-back]")) b.onclick = () => { b.closest(".page").hidden = true; };
$("play").onclick = () => rm.control("toggle");
$("next").onclick = () => libq.next() || rm.control("next"); // играет библиотека — следующая песня списка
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
