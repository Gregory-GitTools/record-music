package io.github.gregorygittools.recordmusic;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.PlaybackParams;
import android.media.audiofx.LoudnessEnhancer;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Голос перевода — закадровый, как в переводных фильмах: песня играет, а в паузы (или с началом строки) голос
 * читает перевод спетой строки. Реплики (секунда песни + текст) присылает текст поверх экрана (www/core/voice.js),
 * а когда какую читать — решается здесь, по секунде плеера: так голос работает и при погасшем экране.
 * Голоса: телефона (TextToSpeech) или Piper — его звук уже готов (WAV от страницы), играет MediaPlayer.
 * Тембр, скорость и громкость — из настроек (settings.voice). Галочка «Приглушить под переводом»
 * (включена) — на время реплики плеер становится тише (фокус звука «можно приглушить»), снята — не трогается
 */
final class Voice {
    private static Voice me;

    static synchronized Voice get(Context c) {
        if (me == null) me = new Voice(c.getApplicationContext());
        return me;
    }

    private static final long TICK = 150, JUMP = 1500;
    private final Context ctx;
    private final Hub hub;
    private final AudioManager am;
    private TextToSpeech tts;
    private boolean ttsReady;
    private volatile List<android.speech.tts.Voice> known;
    private String sig = "";
    private boolean own; // реплики своим голосом (Piper) — без подмены голосом телефона
    private final List<Long> times = new ArrayList<>();
    private final List<String> texts = new ArrayList<>();
    private final Map<Integer, File> clips = new HashMap<>();
    private long last = -1;
    private boolean ticking;
    private int pending; // реплик в очереди телефонного голоса
    private final ArrayDeque<File> queue = new ArrayDeque<>();
    private MediaPlayer player;
    private AudioFocusRequest focus;
    private int session;
    private LoudnessEnhancer boost;

    private Voice(Context ctx) {
        this.ctx = ctx;
        hub = Hub.get(ctx);
        am = ctx.getSystemService(AudioManager.class);
    }

    // ---- настройки голоса ----
    private JSONObject set() {
        try {
            JSONObject v = new JSONObject(hub.settings()).optJSONObject("voice");
            return v == null ? new JSONObject() : v;
        } catch (JSONException e) { return new JSONObject(); }
    }

    /** голос выбирается для каждого языка перевода: voice.by = {"ru": "piper:…", "it": "tts:…"} */
    private String idOf(JSONObject v) {
        JSONObject by = v.optJSONObject("by");
        return by == null ? "tts:" : by.optString(lang(), "tts:");
    }

    private String cueLang = ""; // язык реплик песни: перевод — язык перевода, «Свой» — язык песни
    private String lang() {
        if (!cueLang.isEmpty()) return cueLang;
        try { return new JSONObject(hub.settings()).optString("to", "ru"); } catch (JSONException e) { return "ru"; }
    }

    // ---- голос телефона ----
    private void tts() {
        if (tts != null) return;
        tts = new TextToSpeech(ctx, status -> hub.main.post(() -> {
            ttsReady = status == TextToSpeech.SUCCESS;
            if (!ttsReady) return;
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) { }
                @Override public void onDone(String id) { hub.main.post(() -> { pending = Math.max(0, pending - 1); release(); }); }
                @Override public void onError(String id) { onDone(id); }
            });
            hub.broadcast("voices", "1"); // список голосов телефона готов — окно перерисует выбор
        }));
    }

    /** голоса телефона для языка: [{name, network}]; пока движок речи не готов — null */
    String voices(String lang) {
        JSONArray out = new JSONArray();
        hub.main.post(this::tts);
        if (!ttsReady) return "null"; // ещё неизвестно
        try {
            // движок отдаёт сотни голосов долго — список берётся один раз
            List<android.speech.tts.Voice> list = known;
            if (list == null) {
                Set<android.speech.tts.Voice> all = tts.getVoices();
                if (all == null) return out.toString();
                list = new ArrayList<>(all);
                list.sort((a, b) -> a.getName().compareTo(b.getName()));
                known = list;
            }
            for (android.speech.tts.Voice v : list) {
                if (!v.getLocale().getLanguage().equals(new Locale(lang).getLanguage())) continue;
                if (v.getFeatures() != null && v.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) continue;
                out.put(new JSONObject().put("name", v.getName()).put("network", v.isNetworkConnectionRequired()));
            }
        } catch (RuntimeException | JSONException ignored) { }
        return out.toString();
    }

    private void say(String text) {
        tts();
        if (!ttsReady) return;
        JSONObject v = set();
        String id = idOf(v);
        android.speech.tts.Voice chosen = null;
        if (id.startsWith("tts:") && id.length() > 4 && tts.getVoices() != null) {
            for (android.speech.tts.Voice x : tts.getVoices()) if (x.getName().equals(id.substring(4))) chosen = x;
        }
        if (chosen != null) tts.setVoice(chosen);
        else if (tts.setLanguage(new Locale(lang())) < 0) return; // у телефона нет голоса этого языка (эстонский) — молчать
        tts.setAudioAttributes(attrs());
        tts.setPitch((float) v.optDouble("pitch", 1));
        tts.setSpeechRate((float) v.optDouble("rate", 1));
        Bundle p = new Bundle();
        p.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, (float) Math.min(1, v.optDouble("volume", 1)));
        p.putInt(TextToSpeech.Engine.KEY_PARAM_SESSION_ID, session(v));
        // отстаёт больше чем на две реплики — старые не дочитывать: перевод должен идти рядом с песней
        int mode = pending >= 2 ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD;
        if (mode == TextToSpeech.QUEUE_FLUSH) pending = 0;
        duck();
        pending++;
        tts.speak(text, mode, p, "rm" + System.nanoTime());
    }

    // ---- готовый звук (Piper) ----
    private void play(File f) {
        if (player != null) {
            if (queue.size() >= 1) queue.poll();
            queue.add(f);
            return;
        }
        JSONObject v = set();
        MediaPlayer mp = new MediaPlayer();
        try {
            mp.setAudioAttributes(attrs());
            mp.setAudioSessionId(session(v));
            mp.setDataSource(f.getPath());
            mp.prepare();
            float vol = (float) Math.min(1, v.optDouble("volume", 1));
            mp.setVolume(vol, vol);
            mp.setPlaybackParams(new PlaybackParams().setPitch((float) v.optDouble("pitch", 1)).setSpeed((float) v.optDouble("rate", 1)));
        } catch (IOException | RuntimeException e) {
            mp.release();
            return;
        }
        player = mp;
        duck();
        mp.setOnCompletionListener(x -> {
            x.release();
            player = null;
            File next = queue.poll();
            if (next != null) play(next); else release();
        });
        mp.start();
    }

    // громкость выше 100 % (до 130 %: песня бывает громкой) — усилитель на своём аудиосеансе голоса,
    // один и для голоса телефона, и для Piper
    private int session(JSONObject v) {
        double vol = v.optDouble("volume", 1);
        if (session == 0) session = am.generateAudioSessionId();
        try {
            if (boost == null) boost = new LoudnessEnhancer(session);
            boost.setTargetGain(vol > 1 ? (int) Math.round(2000 * Math.log10(vol)) : 0);
            boost.setEnabled(vol > 1);
        } catch (RuntimeException e) { boost = null; }
        return session;
    }

    // ---- приглушить музыку на время реплики ----
    // галочка «Приглушить под переводом» (включена): голос-подсказка, плеер на время реплики приглушается;
    // снята — музыку не трогать, голос звучит как обычный звук плеера
    private boolean ducking() { return set().optBoolean("dim", true); }

    private AudioAttributes attrs() {
        return new AudioAttributes.Builder()
                .setUsage(ducking() ? AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE : AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build();
    }

    private void duck() {
        if (focus != null || !ducking()) return;
        focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(attrs()).build();
        am.requestAudioFocus(focus);
    }

    private void release() {
        if (focus == null || pending > 0 || player != null) return;
        am.abandonAudioFocusRequest(focus);
        focus = null;
    }

    private void hush() {
        if (tts != null && ttsReady) tts.stop();
        pending = 0;
        queue.clear();
        if (player != null) { player.release(); player = null; }
        release();
    }

    // ---- реплики песни ----
    /** {sig, items:[{t, text}]} — sig пустой: голос выключен */
    void cues(String json) {
        hub.main.post(() -> {
            String s;
            JSONArray items;
            try {
                JSONObject o = new JSONObject(json);
                s = o.optString("sig", "");
                items = o.optJSONArray("items");
                own = o.optBoolean("own", false);
                cueLang = o.optString("lang", "");
            } catch (JSONException e) { return; }
            if (s.equals(sig)) return;
            sig = s;
            times.clear();
            texts.clear();
            clips.clear();
            wipe();
            hush();
            last = -1;
            if (items != null) for (int i = 0; i < items.length(); i++) {
                JSONObject c = items.optJSONObject(i);
                if (c == null) continue;
                times.add(c.optLong("t"));
                texts.add(c.optString("text"));
            }
            if (!sig.isEmpty()) { tts(); tick(); }
        });
    }

    /** звук реплики k (WAV, base64) — для голосов Piper */
    void clip(String forSig, int k, String b64) {
        byte[] data;
        try { data = Base64.decode(b64, Base64.DEFAULT); } catch (IllegalArgumentException e) { return; }
        hub.main.post(() -> {
            if (!forSig.equals(sig)) return;
            File f = new File(dir(), k + ".wav");
            try (FileOutputStream out = new FileOutputStream(f)) { out.write(data); } catch (IOException e) { return; }
            clips.put(k, f);
        });
    }

    private File dir() {
        File d = new File(ctx.getCacheDir(), "voice");
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    private void wipe() {
        File[] fs = dir().listFiles();
        if (fs != null) for (File f : fs) //noinspection ResultOfMethodCallIgnored
            f.delete();
    }

    // каждые 150 мс: какие реплики плеер только что прошёл. Перемотка (скачок) — ничего не читать, начать с нового места
    private void tick() {
        if (ticking) return;
        ticking = true;
        hub.main.postDelayed(new Runnable() {
            @Override public void run() {
                if (sig.isEmpty()) { ticking = false; return; }
                long[] now = hub.now();
                long pos = now[0];
                boolean playing = now[1] == 1;
                if (!playing || last < 0 || pos < last || pos - last > JUMP) {
                    if (pos < last || pos - last > JUMP) hush();
                    last = pos;
                } else {
                    for (int k = 0; k < times.size(); k++) {
                        long t = times.get(k);
                        if (t > last && t <= pos) speak(k);
                    }
                    last = pos;
                }
                hub.main.postDelayed(this, TICK);
            }
        }, TICK);
    }

    private void speak(int k) {
        File f = clips.get(k);
        if (f != null && f.exists()) play(f);
        else if (!own) say(texts.get(k)); // свой голос (Piper) не успел — строка пропускается, другим голосом не читается
    }

    // ---- проба из настроек ----
    void sample(String text, String lang) { hub.main.post(() -> { hush(); if (lang != null && !lang.isEmpty()) cueLang = lang; say(text); }); }

    void sampleClip(String b64) {
        byte[] data;
        try { data = Base64.decode(b64, Base64.DEFAULT); } catch (IllegalArgumentException e) { return; }
        hub.main.post(() -> {
            hush();
            File f = new File(ctx.getCacheDir(), "sample.wav");
            try (FileOutputStream out = new FileOutputStream(f)) { out.write(data); } catch (IOException e) { return; }
            play(f);
        });
    }

    /** текст поверх экрана выключен — голос тоже */
    void stop() { cues("{\"sig\":\"\"}"); }
}
