// Текст песни из LRCLIB (lrclib.net — открытая база, без ключа): синхронный (LRC, строки со временем)
// или простой. Название и исполнитель — из видео YouTube, их чистим от «(Official Video)», «VEVO», « - Topic»
const API = "https://lrclib.net/api/";

const JUNK = /\s*[([](?:official|music|lyric|lyrics|audio|video|visualizer|hd|hq|4k|remaster|remastered|live|clip|видео|клип)[^)\]]*[)\]]/gi;
const FEAT = /\s*[([]?\s*(?:feat\.?|ft\.?|featuring)\s[^)\]]*[)\]]?/gi;

// { title, artist } из данных видео: «Artist - Song (Official Video)» / автор «Artist - Topic»
export function songOf(video) {
  let title = String(video.title || "");
  let artist = String(video.author || "").replace(/\s*-\s*Topic$/i, "").replace(/VEVO$/i, "").replace(/\s*Official$/i, "").trim();
  const dash = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dash) { artist = dash[1].trim(); title = dash[2]; }
  title = title.replace(JUNK, "").replace(FEAT, "").replace(/\s*\|.*$/, "").replace(/["“”]/g, "").trim();
  // несколько исполнителей: «A & B», «A, B», «A x B»; YouTube Music пишет по-русски «A и B»
  artist = artist.replace(FEAT, "").split(/\s+(?:x|×|&|и|and|y|e|et|und)\s+|\s*,\s*/i)[0].trim();
  return { title, artist };
}

const sec = (m, s) => Number(m) * 60 + Number(String(s).replace(":", "."));

// "[01:02.50] текст" → [{ t: 62.5, text, words }]; строки без времени — null (текст не синхронный).
// Время слов (расширенный LRC: «<01:02.50> слово <01:03.10> слово») — в words: [{ t, w }], иначе words = null
export function parseLrc(lrc) {
  const out = [];
  for (const row of String(lrc || "").split(/\r?\n/)) {
    const stamps = [...row.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)];
    if (!stamps.length) continue;
    const body = row.replace(/\[[^\]]*\]/g, "");
    let words = null;
    if (/<\d+:\d+/.test(body)) {
      words = [];
      for (const m of body.matchAll(/<(\d+):(\d+(?:[.:]\d+)?)>([^<]*)/g)) {
        for (const w of m[3].trim().split(/\s+/).filter(Boolean)) words.push({ t: sec(m[1], m[2]), w });
      }
      if (!words.length) words = null;
    }
    const text = body.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
    for (const s of stamps) out.push({ t: sec(s[1], s[2]), text, words });
  }
  return out.length ? out.sort((a, b) => a.t - b.t) : null;
}

const norm = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
// та же песня по названию: совпало или одно содержит другое («Song» и «Song (feat. X)»)
export function sameTitle(a, b) {
  const x = norm(String(a).replace(/[([].*?[)\]]/g, "")), y = norm(String(b).replace(/[([].*?[)\]]/g, ""));
  return !!x && !!y && (x === y || ` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `));
}

// лучший из найденных: синхронный, длина ближе к видео, название совпадает
function pick(list, song, duration) {
  const score = (r) => {
    let s = 0;
    if (r.syncedLyrics) s += 100;
    else if (!r.plainLyrics) s -= 1000;
    if (duration && r.duration) s -= Math.min(60, Math.abs(r.duration - duration) * 3);
    if (norm(r.trackName) === norm(song.title)) s += 30;
    // название другое — это другая песня (поиск по словам находит и соседей по альбому «Clouds»): не брать
    else if (!sameTitle(r.trackName, song.title)) s -= 200;
    // исполнитель известен и не совпал — это чужая песня с тем же названием: её строки бегут не в такт.
    // Чужой текст хуже, чем никакого
    if (norm(r.artistName).includes(norm(song.artist)) || norm(song.artist).includes(norm(r.artistName))) s += 20;
    else if (song.artist) s -= 200;
    return s;
  };
  const best = list.map((r) => [r, score(r)]).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] > -50 ? best[0] : null;
}

// ответ LRCLIB; нет связи, сервер занят или молчит 15 с — ошибка (бросает), а не «текста нет»: иначе сбой сети
// запоминался как «не нашлось», и песня, у которой текст есть, сутки оставалась без него
// LRCLIB пускает несколько запросов подряд и дальше отвечает 429 — между запросами окна не меньше секунды
const SPACE = 1000;
let askAt = 0;
async function ask(path, params) {
  const wait = askAt - Date.now();
  askAt = Math.max(Date.now(), askAt) + SPACE;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  let r;
  try { r = await fetch(API + path + "?" + new URLSearchParams(params), { signal: AbortSignal.timeout(15000) }); }
  catch { throw new Error("нет связи с базой текстов"); }
  if (r.status === 404) return path === "search" ? [] : null;
  if (r.status === 429) throw new Error("база текстов просит подождать");
  if (!r.ok) throw new Error(`база текстов не ответила (${r.status})`);
  return r.json();
}

// → { lines: [{t, text}] | null, plain: "..." | "", duration — длина записи, с, song } или null — текста нет; нет связи — бросает
export async function findLyrics(video, duration) {
  const song = songOf(video);
  if (!song.title) return null;
  let found = null;
  // точная запись: исполнитель, название и та же длина (±3 с) — та же версия песни, что играет, строки в такт.
  // Альбом не передаём: у YouTube Music он часто назван иначе («… (Remastered)»), и LRCLIB тогда не находит
  if (song.artist && duration) {
    const r = await ask("get", { track_name: song.title, artist_name: song.artist, duration: Math.round(duration) });
    if (r && (r.syncedLyrics || r.instrumental) && Math.abs((r.duration || 0) - duration) <= 3) found = r;
  }
  if (!found && song.artist) found = pick(await ask("search", { track_name: song.title, artist_name: song.artist }), song, duration);
  if (!found) found = pick(await ask("search", { q: `${song.artist} ${song.title}`.trim() }), song, duration);
  if (!found) found = pick(await ask("search", { q: song.title }), song, duration);
  if (!found) return null;
  if (found.instrumental) return { lines: null, plain: "", instrumental: true, song };
  return { lines: parseLrc(found.syncedLyrics), plain: found.plainLyrics || "", duration: found.duration || 0, song: { title: found.trackName, artist: found.artistName, album: found.albumName || "" } };
}
