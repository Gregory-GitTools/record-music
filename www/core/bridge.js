// Связь с телефоном (window.RM — Bridge.java): что играет в YouTube Music (или другом плеере), кнопки плеера,
// настройки (одни на окно приложения и текст поверх экрана). В обычном браузере — демо-плеер (для проверки)
const native = window.RM;
export const isApp = !!native;

const subs = { state: [], settings: [], translated: [], voices: [], update: [], queue: [], tell: [], file: [], link: [] };
// телефон присылает: rmPush("state" | "settings" | "translated" | "voices" | "update" | "queue" | "tell" | "file" | "link", данные)
window.rmPush = (kind, data) => subs[kind]?.forEach((f) => f(data));
export const on = (kind, f) => subs[kind].push(f);

export const DEFAULTS = {
  show: true, // текст поверх экрана
  size: 26, // строка песни, px; перевод — 0.72 от неё
  spot: "near", // место текста поверх экрана: near (у нотки) | top | middle | bottom | left | right; прежнее place не берётся
  tr: true, // перевод под строкой
  to: "ru", // язык перевода (app.js TO)
  bubble: 64, // размер нотки на рабочем столе, dp
  shade: 3, // тёмная подложка под текстом: 0 — нет, 1…5 — светлее…темнее
  pin: null, // { title, artist, duration } — текст этой песни, пока играет −1 (минусовка)
  shift: {}, // сдвиг текста по песням, с: { "artist|title": 0.5 }
  from: {}, // язык песни, выбранный вручную: { "artist|title": "es" }
  // голос перевода: by — голос для каждого языка перевода: "tts:<голос телефона>" ("tts:" — обычный) или
  // "piper:<голос Piper>"; pitch — тембр, rate — скорость, volume — громкость 0…1, dim — приглушать музыку под переводом (галочка, включена; прежние duck/quiet не берутся),
  // when — "pause" | "start"
  voice: { on: false, by: {}, pitch: 1, rate: 1, volume: 1, dim: true, when: "pause" },
};

// ---- демо-плеер: песня идёт по часам ----
const demo = {
  st: { app: "demo", title: "Yesterday", artist: "The Beatles", duration: 125000, playing: true, pos: 0, at: Date.now(), speed: 1, access: true },
  now() { const s = this.st; return s.playing ? s.pos + (Date.now() - s.at) * s.speed : s.pos; },
  control(what, ms) {
    const s = this.st;
    s.pos = what === "seek" ? ms : this.now();
    s.at = Date.now();
    if (what === "toggle") s.playing = !s.playing;
    if (what === "next" || what === "prev") s.pos = 0;
    setTimeout(() => window.rmPush("state", { ...s }), 50);
  },
};

export const state = () => (native ? JSON.parse(native.state()) : { ...demo.st });
// позиция песни сейчас, мс — по последнему состоянию
export const position = (st) => (st?.playing ? st.pos + (Date.now() - st.at) * (st.speed || 1) : st?.pos || 0);
export const control = (what, ms = 0) => (native ? native.control(what, ms) : demo.control(what, ms));

// подложка: 0 — нет, 1…5; до 1.26 была галочкой (true — средняя)
export const shadeLevel = (v) => (v === true ? 3 : Math.max(0, Math.min(5, +v || 0)));

export function settings() {
  let s = {};
  try { s = JSON.parse(native ? native.getSettings() || "{}" : localStorage.getItem("rm-settings") || "{}"); } catch { /* испорчены — по умолчанию */ }
  return { ...DEFAULTS, ...s };
}
export function setSettings(patch) {
  const s = { ...settings(), ...patch };
  if (native) native.setSettings(JSON.stringify(s)); // телефон разошлёт всем окнам
  else { localStorage.setItem("rm-settings", JSON.stringify(s)); window.rmPush("settings", s); }
  return s;
}

// перевод готов и сохранён — другие окна берут его из памяти, а не переводят заново
export const translated = (key) => (native ? native.translated(key) : window.rmPush("translated", key));
// сообщение всем окнам: { what: "playlist" } — скачать плейлист, { what: "library" } — библиотека изменилась,
// { what: "stored" } — плейлист добавил песню
export const tell = (msg) => (native ? native.tell(JSON.stringify(msg)) : window.rmPush("tell", msg));

// телефон: доступ к музыке (уведомления), окно поверх экрана, поиск в YouTube Music
export const call = (name, ...args) => (native?.[name] ? native[name](...args) : null);
