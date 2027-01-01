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
        @Override public void onPlaybackStateChanged(PlaybackState s) {
            push();
            // этот плеер встал — может, играет уже другой (или тот же плеер завёл новую сессию)
            if (s == null || s.getState() != PlaybackState.STATE_PLAYING) recheck(); else remember(ctrl);
        }
        @Override public void onMetadataChanged(MediaMetadata m) { push(); }
        @Override public void onQueueChanged(List<android.media.session.MediaSession.QueueItem> q) { broadcast("queue", "0"); }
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

    // «Специальные возможности»: прямо на страницу службы пускают только системные приложения
    void openAccessibility() {
        start(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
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

    private long checked;

    /** сверить, с тем ли плеером связь: сессия могла смениться без сигнала (Samsung, YouTube Music заводит новую) —
     * тогда кнопка «играть» и время текста расходятся с музыкой. Зовут страницы (раз в 5 с) и кнопки плеера */
    void recheck() {
        main.post(() -> {
            long t = SystemClock.elapsedRealtime();
            if (t - checked < 2000 || !hasAccess()) return;
            checked = t;
            try {
                pick(ctx.getSystemService(MediaSessionManager.class).getActiveSessions(new ComponentName(ctx, Listener.class)), false);
            } catch (SecurityException e) { listening = false; }
        });
    }

    private void pick(List<MediaController> list) { pick(list, true); }

    // последний игравший плеер помнится и после перезапуска
    private void remember(MediaController c) {
        PlaybackState p = c == null ? null : c.getPlaybackState();
        if (p == null || p.getState() != PlaybackState.STATE_PLAYING) return;
        String pkg = c.getPackageName();
        if (!pkg.equals(prefs.getString("last-player", ""))) prefs.edit().putString("last-player", pkg).apply();
    }

    // играющий → последний игравший (пауза в n7player не отдаёт связь YouTube Music) → YouTube Music → первый.
    // same — разослать и без смены плеера
    private void pick(List<MediaController> list, boolean same) {
        MediaController best = null;
        String last = prefs.getString("last-player", YTM);
        if (list != null) {
            int bestRank = -1;
            for (MediaController c : list) {
                PlaybackState p = c.getPlaybackState();
                boolean playing = p != null && p.getState() == PlaybackState.STATE_PLAYING;
                String pkg = c.getPackageName();
                int rank = (playing ? 4 : 0) + (pkg.equals(last) ? 2 : 0) + (YTM.equals(pkg) ? 1 : 0);
                if (rank > bestRank) { bestRank = rank; best = c; }
            }
        }
        remember(best);
        MediaController was = ctrl;
        if (was != null && best != null && was.getSessionToken().equals(best.getSessionToken())) { if (same) push(); return; }
        if (was == null && best == null) { if (same) push(); return; }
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

    /** очередь плеера (плейлист, что играет): [{title, artist, duration}] — её песни скачиваются заранее (playlist.js) */
    String queue() {
        org.json.JSONArray out = new org.json.JSONArray();
        MediaController c = ctrl;
        List<android.media.session.MediaSession.QueueItem> q = c == null ? null : c.getQueue();
        if (q != null) for (android.media.session.MediaSession.QueueItem it : q) {
            android.media.MediaDescription d = it.getDescription();
            if (d == null || d.getTitle() == null) continue;
            android.os.Bundle x = d.getExtras();
            long ms = x == null ? 0 : x.getLong(MediaMetadata.METADATA_KEY_DURATION, 0);
            try {
                out.put(new JSONObject().put("title", d.getTitle().toString())
                        .put("artist", d.getSubtitle() == null ? "" : d.getSubtitle().toString()).put("duration", ms));
            } catch (JSONException ignored) { }
        }
        return out.toString();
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
        checked = 0;
        if (what.equals("toggle") || what.equals("stop")) {
            // нажали — сначала свериться с плеерами: кнопка должна попасть в тот, что играет сейчас
            try { pick(ctx.getSystemService(MediaSessionManager.class).getActiveSessions(new ComponentName(ctx, Listener.class)), false); }
            catch (SecurityException ignored) { }
        }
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
            case "stop": t.stop(); break;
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
    // плееры: кнопка в окне приложения, пакет, поиск на его сайте (−1, если плеер не играет по запросу), имя
    private static final String[][] PLAYERS = {
            { "ytm", YTM, "https://music.youtube.com/search?q=", "YouTube Music" },
            { "spotify", SPOTIFY, "https://open.spotify.com/search/", "Spotify" },
            { "apple", "com.apple.android.music", "https://music.apple.com/search?term=", "Apple Music" },
            { "tidal", "com.aspiro.tidal", "https://listen.tidal.com/search?q=", "Tidal" },
            { "qobuz", "com.qobuz.music", "https://play.qobuz.com/search?q=", "Qobuz" },
            { "deezer", "deezer.android.app", "https://www.deezer.com/search/", "Deezer" },
            { "amazon", "com.amazon.mp3", "https://music.amazon.com/search/", "Amazon Music" },
            // свои файлы на телефоне; поиска в сети нет — −1 ищет в YouTube Music
            { "n7", "com.n7mobile.nplayer", "https://music.youtube.com/search?q=", "n7player" },
    };

    /**
     * −1: включить минусовку сразу в том плеере, что играет (незнакомый — сам, если умеет играть по запросу, иначе YouTube Music).
     * Плеер умеет «играть по запросу» — сам находит и играет; иначе — то же через Android
     * (как голосовой помощник: «включи … в YouTube Music»); последнее — поиск на его сайте
     */
    void search(String q) {
        MediaController c = ctrl;
        String[] p = PLAYERS[0];
        if (c != null) for (String[] x : PLAYERS) if (x[1].equals(c.getPackageName())) p = x;
        PlaybackState st = c == null ? null : c.getPlaybackState();
        if (st != null && (p[1].equals(c.getPackageName()) || p == PLAYERS[0]) && (st.getActions() & PlaybackState.ACTION_PLAY_FROM_SEARCH) != 0) {
            c.getTransportControls().playFromSearch(q, new android.os.Bundle());
            return;
        }
        Intent play = new Intent(android.provider.MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH)
                .putExtra(android.provider.MediaStore.EXTRA_MEDIA_FOCUS, "vnd.android.cursor.item/*")
                .putExtra(android.app.SearchManager.QUERY, q).setPackage(p[1]);
        String web = p[2] + Uri.encode(q);
        start(play, new Intent(Intent.ACTION_VIEW, Uri.parse(web)));
    }

    /**
     * плееры для выбора: [{id, name, on — стоит на телефоне, icon — его значок (data:), now — играет}].
     * Только музыкальные плееры из PLAYERS: поиск всех «музыкальных» приложений находил и Google, и YouTube — лишнее
     */
    String players() {
        org.json.JSONArray out = new org.json.JSONArray();
        android.content.pm.PackageManager pm = ctx.getPackageManager();
        MediaController c = ctrl;
        String now = c == null ? "" : c.getPackageName();
        for (String[] x : PLAYERS) {
            JSONObject o = new JSONObject();
            try {
                o.put("id", x[0]).put("name", x[3]).put("now", x[1].equals(now));
                try {
                    android.graphics.drawable.Drawable d = pm.getApplicationIcon(x[1]);
                    o.put("on", true).put("icon", png(d));
                } catch (android.content.pm.PackageManager.NameNotFoundException e) { o.put("on", false); }
            } catch (JSONException ignored) { }
            out.put(o);
        }
        return out.toString();
    }

    private static String png(android.graphics.drawable.Drawable d) {
        int n = 96;
        android.graphics.Bitmap b = android.graphics.Bitmap.createBitmap(n, n, android.graphics.Bitmap.Config.ARGB_8888);
        android.graphics.Canvas cv = new android.graphics.Canvas(b);
        d.setBounds(0, 0, n, n);
        d.draw(cv);
        java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
        b.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, bo);
        return "data:image/png;base64," + android.util.Base64.encodeToString(bo.toByteArray(), android.util.Base64.NO_WRAP);
    }

    /** пакет плеера, с которым связь (значок на нотке), или "" */
    String playerPkg() {
        MediaController c = ctrl;
        return c == null ? "" : c.getPackageName();
    }

    /** открыть плеер ("ytm", "spotify", "apple", …); нет на телефоне — его страница в Google Play.
     * Другой знакомый плеер закрывается: музыка в нём останавливается, приложение выгружается из памяти */
    void openPlayer(String which) {
        String pkg = which != null && which.contains(".") ? which : YTM; // незнакомый плеер — по пакету
        for (String[] x : PLAYERS) if (x[0].equals(which)) pkg = x[1];
        Intent i = ctx.getPackageManager().getLaunchIntentForPackage(pkg);
        if (i != null) { closeOthers(pkg); prefs.edit().putString("last-player", pkg).apply(); }
        start(i, new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + pkg)),
                new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=" + pkg)));
    }

    private void closeOthers(String keep) {
        java.util.Set<String> known = new java.util.HashSet<>();
        for (String[] x : PLAYERS) known.add(x[1]);
        java.util.Set<String> stopped = new java.util.HashSet<>();
        try {
            for (MediaController c : ctx.getSystemService(MediaSessionManager.class).getActiveSessions(new ComponentName(ctx, Listener.class))) {
                String p = c.getPackageName();
                if (p.equals(keep) || !known.contains(p)) continue;
                c.getTransportControls().stop();
                stopped.add(p);
            }
        } catch (SecurityException ignored) { } // нет доступа к музыке — останавливать нечем
        // остановленный плеер снимает уведомление не сразу — выгрузить его чуть позже
        main.postDelayed(() -> {
            android.app.ActivityManager am = ctx.getSystemService(android.app.ActivityManager.class);
            for (String p : stopped) am.killBackgroundProcesses(p);
        }, 2000);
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
