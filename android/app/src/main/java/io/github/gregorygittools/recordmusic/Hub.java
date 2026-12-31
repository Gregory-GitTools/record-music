package io.github.gregorygittools.recordmusic;

import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSessionManager;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.webkit.WebView;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * Что играет на телефоне: сессия плеера (YouTube Music, если он есть среди играющих), её песня, позиция и кнопки.
 * Сессии видны приложению с доступом к уведомлениям (Listener). Всё, что меняется, рассылается обоим окнам —
 * приложению и тексту поверх экрана (window.rmPush в www/core/bridge.js). Здесь же — общие настройки текста.
 */
final class Hub {
    static final String YTM = "com.google.android.apps.youtube.music";
    static final String SPOTIFY = "com.spotify.music";
    private static Hub me;

    static synchronized Hub get(Context c) {
        if (me == null) me = new Hub(c.getApplicationContext());
        return me;
    }

    final Context ctx;
    final Handler main = new Handler(Looper.getMainLooper());
    private final SharedPreferences prefs;
    private final List<WebView> views = new CopyOnWriteArrayList<>();
    private final List<Runnable> settingsWatch = new CopyOnWriteArrayList<>();
    private final List<Runnable> stateWatch = new CopyOnWriteArrayList<>();
    private volatile MediaController ctrl;
    private boolean listening;

    private final MediaController.Callback cb = new MediaController.Callback() {
        @Override public void onPlaybackStateChanged(PlaybackState s) { push(); }
        @Override public void onMetadataChanged(MediaMetadata m) { push(); }
        @Override public void onSessionDestroyed() { connect(); }
    };
    private final MediaSessionManager.OnActiveSessionsChangedListener sessions = this::pick;

    private Hub(Context ctx) {
        this.ctx = ctx;
        prefs = ctx.getSharedPreferences("record-music", Context.MODE_PRIVATE);
    }

    void attach(WebView v) { views.add(v); }
    void detach(WebView v) { views.remove(v); }
    void watchSettings(Runnable r) { settingsWatch.add(r); }
    void unwatchSettings(Runnable r) { settingsWatch.remove(r); }
    void watchState(Runnable r) { stateWatch.add(r); }
    void unwatchState(Runnable r) { stateWatch.remove(r); }

    // ---- доступ к музыке ----
    boolean hasAccess() {
        String s = Settings.Secure.getString(ctx.getContentResolver(), "enabled_notification_listeners");
        return s != null && s.contains(new ComponentName(ctx, Listener.class).flattenToString());
    }

    void openAccess() {
        Intent i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS)
                    .putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME, new ComponentName(ctx, Listener.class).flattenToString());
        }
        start(i, new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
    }

    /** подключиться к сессиям плееров (после выдачи доступа, при старте) — на главном потоке */
    void connect() {
        main.post(() -> {
            if (!hasAccess()) { push(); return; }
            MediaSessionManager msm = ctx.getSystemService(MediaSessionManager.class);
            ComponentName cn = new ComponentName(ctx, Listener.class);
            try {
                if (!listening) { msm.addOnActiveSessionsChangedListener(sessions, cn, main); listening = true; }
                pick(msm.getActiveSessions(cn));
            } catch (SecurityException e) {
                listening = false;
                push();
            }
        });
    }

    // играющий YouTube Music → любой играющий → YouTube Music → первый
    private void pick(List<MediaController> list) {
        MediaController best = null;
        if (list != null) {
            int bestRank = -1;
            for (MediaController c : list) {
                PlaybackState p = c.getPlaybackState();
                boolean playing = p != null && p.getState() == PlaybackState.STATE_PLAYING;
                int rank = (playing ? 2 : 0) + (YTM.equals(c.getPackageName()) ? 1 : 0);
                if (rank > bestRank) { bestRank = rank; best = c; }
            }
        }
        MediaController was = ctrl;
        if (was != null && best != null && was.getSessionToken().equals(best.getSessionToken())) { push(); return; }
        if (was != null) was.unregisterCallback(cb);
        ctrl = best;
        if (best != null) best.registerCallback(cb, main);
        push();
    }

    String state() {
        JSONObject o = new JSONObject();
        try {
            o.put("access", hasAccess());
            MediaController c = ctrl;
            if (c != null) {
                o.put("app", c.getPackageName());
                MediaMetadata m = c.getMetadata();
                if (m != null) {
                    o.put("title", str(m, MediaMetadata.METADATA_KEY_TITLE, MediaMetadata.METADATA_KEY_DISPLAY_TITLE));
                    o.put("artist", str(m, MediaMetadata.METADATA_KEY_ARTIST, MediaMetadata.METADATA_KEY_ALBUM_ARTIST, MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE));
                    o.put("album", str(m, MediaMetadata.METADATA_KEY_ALBUM));
                    o.put("duration", m.getLong(MediaMetadata.METADATA_KEY_DURATION));
                }
                PlaybackState p = c.getPlaybackState();
                if (p != null) {
                    boolean playing = p.getState() == PlaybackState.STATE_PLAYING;
                    long pos = p.getPosition();
                    if (playing && p.getLastPositionUpdateTime() > 0) {
                        pos += (long) ((SystemClock.elapsedRealtime() - p.getLastPositionUpdateTime()) * p.getPlaybackSpeed());
                    }
                    o.put("playing", playing);
                    o.put("pos", Math.max(0, pos));
                    o.put("speed", playing ? p.getPlaybackSpeed() : 1);
                }
            }
            o.put("at", System.currentTimeMillis());
        } catch (JSONException ignored) { }
        return o.toString();
    }

    /** {позиция мс, 1 — играет} — для голоса перевода (Voice) */
    long[] now() {
        MediaController c = ctrl;
        PlaybackState p = c == null ? null : c.getPlaybackState();
        if (p == null) return new long[]{0, 0};
        boolean playing = p.getState() == PlaybackState.STATE_PLAYING;
        long pos = p.getPosition();
        if (playing && p.getLastPositionUpdateTime() > 0) {
            pos += (long) ((SystemClock.elapsedRealtime() - p.getLastPositionUpdateTime()) * p.getPlaybackSpeed());
        }
        return new long[]{Math.max(0, pos), playing ? 1 : 0};
    }

    private static String str(MediaMetadata m, String... keys) {
        for (String k : keys) {
            CharSequence v = m.getText(k);
            if (v != null && v.length() > 0) return v.toString();
        }
        return "";
    }

    void control(String what, double ms) {
        MediaController c = ctrl;
        if (c == null) {
            // плеер ещё не играл: кнопка «играть» — как на наушниках; Android отдаёт её последнему плееру
            if ("toggle".equals(what)) {
                android.media.AudioManager am = ctx.getSystemService(android.media.AudioManager.class);
                am.dispatchMediaKeyEvent(new android.view.KeyEvent(android.view.KeyEvent.ACTION_DOWN, android.view.KeyEvent.KEYCODE_MEDIA_PLAY));
                am.dispatchMediaKeyEvent(new android.view.KeyEvent(android.view.KeyEvent.ACTION_UP, android.view.KeyEvent.KEYCODE_MEDIA_PLAY));
            }
            return;
        }
        MediaController.TransportControls t = c.getTransportControls();
        PlaybackState p = c.getPlaybackState();
        switch (what) {
            case "toggle":
                if (p != null && p.getState() == PlaybackState.STATE_PLAYING) t.pause(); else t.play();
                break;
            case "next": t.skipToNext(); break;
            case "prev": t.skipToPrevious(); break;
            case "seek": t.seekTo((long) ms); break;
        }
    }

    // ---- рассылка окнам ----
    void push() {
        broadcast("state", state());
        for (Runnable r : stateWatch) main.post(r);
    }

    void broadcast(String kind, String json) {
        String js = "window.rmPush&&rmPush('" + kind + "'," + json + ")";
        for (WebView v : views) v.post(() -> v.evaluateJavascript(js, null));
    }

    // ---- настройки текста (одни на оба окна) ----
    String settings() { return prefs.getString("settings", "{}"); }

    void setSettings(String json) {
        try { json = new JSONObject(json).toString(); } catch (JSONException e) { return; }
        prefs.edit().putString("settings", json).apply();
        broadcast("settings", json);
        for (Runnable r : settingsWatch) main.post(r);
    }

    boolean flag(String key, boolean def) {
        try { return new JSONObject(settings()).optBoolean(key, def); } catch (JSONException e) { return def; }
    }

    void setFlag(String key, boolean v) {
        try { setSettings(new JSONObject(settings()).put(key, v).toString()); } catch (JSONException ignored) { }
    }

    // ---- YouTube Music ----
    /** −1: поиск в том плеере, что играет (Spotify — у него, иначе — YouTube Music) */
    // плееры: окно приложения (кнопки на пустом экране), пакет, поиск в нём (−1), его сайт
    private static final String[][] PLAYERS = {
            { "ytm", YTM, "https://music.youtube.com/search?q=" },
            { "spotify", SPOTIFY, "https://open.spotify.com/search/" },
            { "apple", "com.apple.android.music", "https://music.apple.com/search?term=" },
            { "tidal", "com.aspiro.tidal", "https://listen.tidal.com/search?q=" },
            { "qobuz", "com.qobuz.music", "https://play.qobuz.com/search?q=" },
            { "deezer", "deezer.android.app", "https://www.deezer.com/search/" },
            { "amazon", "com.amazon.mp3", "https://music.amazon.com/search/" },
    };

    /** искать в том плеере, что играет (незнакомый плеер — YouTube Music): его приложение, иначе сайт */
    void search(String q) {
        MediaController c = ctrl;
        String[] p = PLAYERS[0];
        if (c != null) for (String[] x : PLAYERS) if (x[1].equals(c.getPackageName())) p = x;
        String web = p[2] + Uri.encode(q);
        Intent own = SPOTIFY.equals(p[1]) ? new Intent(Intent.ACTION_VIEW, Uri.parse("spotify:search:" + Uri.encode(q)))
                : new Intent(Intent.ACTION_VIEW, Uri.parse(web));
        start(own.setPackage(p[1]), new Intent(Intent.ACTION_VIEW, Uri.parse(web)));
    }

    /** открыть плеер ("ytm", "spotify", "apple", …); нет на телефоне — его страница в Google Play */
    void openPlayer(String which) {
        String pkg = YTM;
        for (String[] x : PLAYERS) if (x[0].equals(which)) pkg = x[1];
        Intent i = ctx.getPackageManager().getLaunchIntentForPackage(pkg);
        start(i, new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + pkg)),
                new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=" + pkg)));
    }

    void openApp() {
        start(new Intent(ctx, MainActivity.class));
    }

    // первое, что открывается: приложение → его замена (Google Play, сайт) → …
    private void start(Intent... tries) {
        for (Intent i : tries) {
            if (i == null) continue;
            try { ctx.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); return; }
            catch (ActivityNotFoundException ignored) { }
        }
    }
}
