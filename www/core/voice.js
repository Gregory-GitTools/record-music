// Голос перевода — закадровый, поверх песни: строка спета (в паузу) или только началась — голос читает её перевод.
// Когда читать, решает телефон (Voice.java) по секунде плеера — и при погасшем экране. Отсюда ему уходят
// «реплики» (секунда + текст), а для голосов Piper — готовый звук каждой реплики (WAV)
import * as rm from "./bridge.js";
import { VOICES, COUNTRY, synth, wav, toLoad } from "./voice-piper.js";
export { toLoad };

export const SAMPLE = "Проверка голоса. Так будет звучать перевод.";
const SAMPLES = {
  en: "Voice check. This is how the translation will sound.",
  et: "Hääle proov. Nii kõlab tõlge.",
  it: "Prova della voce. Così suonerà la traduzione.",
  es: "Prueba de voz. Así sonará la traducción.",
  fr: "Essai de voix. Voici comment sonnera la traduction.",
  pt: "Teste de voz. É assim que a tradução vai soar.",
  el: "Δοκιμή φωνής. Έτσι θα ακούγεται η μετάφραση.",
  hu: "Hangpróba. Így fog szólni a fordítás.",
  hr: "Proba glasa. Ovako će zvučati prijevod.",
  bs: "Proba glasa. Ovako će zvučati prijevod.",
  vi: "Thử giọng. Bản dịch sẽ nghe như thế này.",
  ja: "音声テスト。翻訳はこのように聞こえます。",
  ar: "تجربة الصوت. هكذا ستبدو الترجمة.",
};

// голоса Piper для языка перевода: [{ id: "piper:ru_RU-ruslan-medium", name }]
export function piperVoices(lang) {
  if (lang === "ru") return VOICES.map((v) => ({ id: "piper:" + v.id, name: v.name }));
  const c = COUNTRY[lang];
  const name = c && (c.speaker || c.id.split("-")[1].replace(/^./, (x) => x.toUpperCase()));
  return c ? [{ id: "piper:" + c.id, name }] : [];
}

// голоса телефона: [{ id: "tts:<имя>", name }] — список даёт Android; пока движок речи не готов — null.
// Android отвечает долго (~0,1 с на язык) — список запоминается, пока телефон не скажет «голоса сменились»
const phoneKnown = {};
rm.on("voices", () => { for (const k in phoneKnown) delete phoneKnown[k]; });
export function phoneVoices(lang) {
  if (lang in phoneKnown) return phoneKnown[lang];
  let list = [];
  try { list = JSON.parse(rm.call("ttsVoices", lang) || "[]"); } catch { /* нет телефона */ }
  if (!list) return null;
  // «…-language» — тот же обычный голос; у голоса из сети есть такой же без сети — берём его
  list = list.filter((v) => !/-language$/.test(v.name) && !(v.network && list.some((x) => !x.network && x.name === v.name.replace(/-network$/, "-local"))));
  return (phoneKnown[lang] = list.map((v, i) => ({ id: "tts:" + v.name, name: `Голос ${i + 1}${v.network ? " (сеть)" : ""}` })));
}

// голос для языка перевода: выбранный для этого языка — или обычный голос телефона, а нет у телефона
// такого языка (эстонский) — первый свой (Piper)
export function voiceId(set, to = set.to) {
  const v = { ...rm.DEFAULTS.voice, ...set.voice };
  const phone = phoneVoices(to), own = piperVoices(to);
  const ok = (id) => (id?.startsWith("piper:") ? own.some((p) => p.id === id)
    : id?.startsWith("tts:") && (phone === null || (phone.length > 0 && (id === "tts:" || phone.some((p) => p.id === id)))));
  const saved = v.by?.[to] ?? v.id; // v.id — выбор версии 1.1, тогда один на все языки
  if (ok(saved)) return saved;
  return phone && !phone.length && own.length ? own[0].id : "tts:";
}

async function base64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// проба голоса из настроек (кнопка «Проба», выбор голоса в окне «Языки»); onStatus(текст, доля скачанного)
export async function sample(set, onStatus, lang = set.to) {
  const v = { ...rm.DEFAULTS.voice, ...set.voice, id: voiceId(set, lang) };
  const text = SAMPLES[lang] || SAMPLE;
  if (v.id.startsWith("piper:")) {
    const clip = await synth(text, v.id.slice(6), (f, what) => onStatus?.(`Скачиваю голос (${what}) — ${Math.round(f * 100)}%`, f));
    onStatus?.("");
    rm.call("voicePlay", await base64(wav(clip)));
  } else rm.call("voiceSay", text, lang);
}

// реплики песни → телефону; song — createSong() окна, которое читает (текст поверх экрана)
// active() — давать ли реплики из этого окна: окно приложения даёт их, только пока нет текста поверх экрана
// (иначе — он, даже спрятанный: или окно приложения, или текст поверх экрана)
export function createVoice(song, { active = () => true } = {}) {
  let sent = null, job = 0;

  function update() {
    if (!active()) { sent = null; job++; return; }
    const lang = song.sayLang || song.set.to;
    const v = { ...rm.DEFAULTS.voice, ...song.set.voice, id: voiceId(song.set, lang) };
    const on = v.on && !!song.lines && song.say.length > 0;
    const sig = on ? [song.key, lang, song.shift(), v.when, v.id].join("|") : "";
    if (sig === sent) return;
    sent = sig;
    const my = ++job;
    if (!on) { rm.call("voiceCues", JSON.stringify({ sig: "", items: [] })); return; }
    const shift = song.shift();
    const items = song.lines
      .map((l, i) => ({ i, t: Math.max(0, Math.round(((v.when === "start" ? l.t : l.end) - shift) * 1000)), text: (song.say[i] || "").trim() }))
      .filter((c) => c.text);
    // own — свой голос (Piper): его звука для реплики нет — телефон молчит, а не читает другим голосом
    rm.call("voiceCues", JSON.stringify({ sig, lang, own: v.id.startsWith("piper:"), items: items.map(({ t, text }) => ({ t, text })) }));
    if (v.id.startsWith("piper:")) clips(my, sig, v.id.slice(6), items);
  }

  // звук реплик Piper — по одной, начиная с той, что поётся сейчас (потом — пропущенные в начале)
  async function clips(my, sig, id, items) {
    const now = song.now() * 1000;
    const first = Math.max(0, items.findIndex((c) => c.t >= now));
    const order = [...items.keys()].slice(first).concat([...items.keys()].slice(0, first));
    for (const k of order) {
      if (my !== job) return;
      // строка не озвучилась (одни знаки, «…») — пропустить её, остальные озвучивать дальше
      try {
        const b = await base64(wav(await synth(items[k].text, id)));
        if (my !== job) return;
        rm.call("voiceClip", sig, k, b);
      } catch (e) {
        if (k === order[0]) song.status ||= `Голос не загрузился: ${e.message}`;
      }
    }
  }

  rm.on("voices", update); // голоса телефона стали известны — мог смениться голос по умолчанию
  return { update };
}
