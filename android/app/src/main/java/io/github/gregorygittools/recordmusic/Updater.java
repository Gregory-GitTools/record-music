package io.github.gregorygittools.recordmusic;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Обновление из приложения: новая сборка — выпуск (Release) на GitHub с файлом RecordMusic.apk и тегом v1.2.
 * Приложение спрашивает последний выпуск, сравнивает версию со своей и по кнопке скачивает и ставит его
 * (PackageInstaller: Android один раз спросит «разрешить установку из этого приложения», потом — «Обновить»).
 * Состояние уходит окну: rmPush("update", {ver, now, size, got, state}); state — "" | "new" | "load" | "install" | "error"
 */
final class Updater {
    static final String REPO = "Gregory-GitTools/record-music";
    static final String APK = "RecordMusic.apk";
    private static Updater me;

    static synchronized Updater get(Context c) {
        if (me == null) me = new Updater(c.getApplicationContext());
        return me;
    }

    private final Context ctx;
    private final Hub hub;
    private volatile String ver = "", url = "", state = "", error = "";
    private volatile long size, got, checked;

    private Updater(Context ctx) {
        this.ctx = ctx;
        hub = Hub.get(ctx);
    }

    String current() {
        try { return ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName; }
        catch (PackageManager.NameNotFoundException e) { return ""; }
    }

    String status() {
        try {
            return new JSONObject().put("now", current()).put("ver", ver).put("size", size).put("got", got)
                    .put("state", state).put("error", error).put("checked", checked > 0).toString();
        } catch (JSONException e) { return "{}"; }
    }

    private void push() { hub.broadcast("update", status()); }

    /** спросить GitHub о последнем выпуске; force — даже если спрашивали меньше 6 часов назад */
    void check(boolean force) {
        if (!force && System.currentTimeMillis() - checked < 6 * 3600_000L) { push(); return; }
        if ("load".equals(state) || "install".equals(state)) return;
        new Thread(() -> {
            try {
                HttpURLConnection c = open("https://api.github.com/repos/" + REPO + "/releases/latest");
                c.setRequestProperty("Accept", "application/vnd.github+json");
                if (c.getResponseCode() == 404) { ver = ""; state = ""; error = ""; checked = System.currentTimeMillis(); push(); return; }
                JSONObject r = new JSONObject(read(c));
                String tag = r.optString("tag_name").replaceFirst("^[^0-9]*", "");
                JSONArray assets = r.optJSONArray("assets");
                String link = "";
                long len = 0;
                if (assets != null) for (int i = 0; i < assets.length(); i++) {
                    JSONObject a = assets.getJSONObject(i);
                    if (APK.equals(a.optString("name"))) { link = a.optString("browser_download_url"); len = a.optLong("size"); }
                }
                checked = System.currentTimeMillis();
                error = "";
                if (!link.isEmpty() && newer(tag, current())) { ver = tag; url = link; size = len; state = "new"; }
                else { ver = ""; state = ""; }
            } catch (IOException | JSONException e) {
                state = "error";
                error = "Нет связи с GitHub";
            }
            push();
        }).start();
    }

    /** 1.10 новее 1.9: сравнение по числам */
    static boolean newer(String a, String b) {
        String[] x = a.split("\\."), y = b.split("\\.");
        for (int i = 0; i < Math.max(x.length, y.length); i++) {
            int p = i < x.length ? num(x[i]) : 0, q = i < y.length ? num(y[i]) : 0;
            if (p != q) return p > q;
        }
        return false;
    }

    private static int num(String s) {
        try { return Integer.parseInt(s.replaceAll("\\D", "")); } catch (NumberFormatException e) { return 0; }
    }

    /** скачать выпуск и отдать установщику Android */
    void install() {
        if (!"new".equals(state) && !"error".equals(state)) return;
        if (url.isEmpty()) { check(true); return; }
        state = "load";
        got = 0;
        error = "";
        push();
        new Thread(() -> {
            PackageInstaller pi = ctx.getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            sp.setAppPackageName(ctx.getPackageName());
            int id = -1;
            try {
                id = pi.createSession(sp);
                try (PackageInstaller.Session s = pi.openSession(id)) {
                    HttpURLConnection c = open(url);
                    if (c.getResponseCode() != 200) throw new IOException("ответ " + c.getResponseCode());
                    if (c.getContentLengthLong() > 0) size = c.getContentLengthLong();
                    long last = 0;
                    try (InputStream in = c.getInputStream(); OutputStream out = s.openWrite(APK, 0, size > 0 ? size : -1)) {
                        byte[] buf = new byte[64 * 1024];
                        for (int n; (n = in.read(buf)) > 0; ) {
                            out.write(buf, 0, n);
                            got += n;
                            if (got - last > 200_000) { last = got; push(); }
                        }
                        s.fsync(out);
                    }
                    state = "install";
                    push();
                    Intent done = new Intent(ctx, Done.class);
                    s.commit(PendingIntent.getBroadcast(ctx, 7, done, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE).getIntentSender());
                }
            } catch (IOException | RuntimeException e) {
                if (id >= 0) try { pi.abandonSession(id); } catch (RuntimeException ignored) { }
                state = "error";
                error = "Не скачалось";
                push();
            }
        }).start();
    }

    private static HttpURLConnection open(String u) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(u).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("User-Agent", "record-music");
        return c;
    }

    private static String read(HttpURLConnection c) throws IOException {
        try (InputStream in = c.getInputStream()) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
            return b.toString("UTF-8");
        }
    }

    /** ответ установщика: нужно согласие — показать его окно; не поставилось — сказать окну */
    public static class Done extends BroadcastReceiver {
        @Override
        public void onReceive(Context c, Intent i) {
            Updater u = get(c);
            int st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            if (st == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                Intent confirm = i.getParcelableExtra(Intent.EXTRA_INTENT);
                if (confirm != null) c.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                return;
            }
            if (st != PackageInstaller.STATUS_SUCCESS) {
                u.state = "error";
                u.error = st == PackageInstaller.STATUS_FAILURE_ABORTED ? "Установка отменена" : "Не установилось";
                u.push();
            }
        }
    }
}
