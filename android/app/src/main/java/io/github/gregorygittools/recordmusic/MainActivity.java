package io.github.gregorygittools.recordmusic;

import android.app.Activity;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.WindowInsets;
import android.webkit.WebView;
import android.widget.FrameLayout;

/**
 * Окно приложения: www/index.html между системными строками. Отступы — у рамки вокруг WebView:
 * сам WebView свои отступы не учитывает, и страница уходила под строку состояния и кнопки
 */
public class MainActivity extends Activity {
    private static java.lang.ref.WeakReference<MainActivity> open;
    private WebView web;

    /** закрыть приложение (корзина, ✕ в панели) — окно тоже */
    static void finishAll() {
        MainActivity a = open == null ? null : open.get();
        if (a != null) a.finishAndRemoveTask();
    }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        open = new java.lang.ref.WeakReference<>(this);
        Hub.get(this).setFlag("closed", false); // приложение открыли снова — кружок вернётся
        web = Web.make(this, "index.html", new Bridge(this));
        web.setBackgroundColor(Color.parseColor("#1b1b1f"));
        FrameLayout box = new FrameLayout(this);
        box.setBackgroundColor(Color.parseColor("#1b1b1f"));
        box.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        box.setOnApplyWindowInsetsListener((v, ins) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets b = ins.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                v.setPadding(b.left, b.top, b.right, b.bottom);
            } else {
                v.setPadding(ins.getSystemWindowInsetLeft(), ins.getSystemWindowInsetTop(), ins.getSystemWindowInsetRight(), ins.getSystemWindowInsetBottom());
            }
            return WindowInsets.CONSUMED;
        });
        setContentView(box);
        Hub.get(this).connect();
        Updater.get(this).check(); // при старте: нет ли новой версии
        shared(getIntent());
    }

    @Override
    protected void onNewIntent(android.content.Intent i) {
        super.onNewIntent(i);
        setIntent(i);
        shared(i);
    }

    // ---- плейлист, которым поделились из YouTube Music или Spotify: список песен читается в фоне (Links) ----
    private static String pending; // ответ ждёт страницу

    static synchronized String takeLink() { String p = pending; pending = null; return p == null ? "" : p; }

    private void shared(android.content.Intent i) {
        if (i == null || !android.content.Intent.ACTION_SEND.equals(i.getAction())) return;
        String text = i.getStringExtra(android.content.Intent.EXTRA_TEXT);
        i.setAction(null); // поворот экрана не прочитает его снова
        String link = Links.find(text);
        readLink(link != null ? link : String.valueOf(text));
    }

    void readLink(String link) {
        tellLink("{\"state\":\"load\"}");
        new Thread(() -> {
            String json;
            try { json = Links.read(link).toString(); }
            catch (Exception e) { json = "{\"error\":" + org.json.JSONObject.quote(String.valueOf(e.getMessage())) + ",\"link\":" + org.json.JSONObject.quote(link) + "}"; }
            String j = json;
            runOnUiThread(() -> tellLink(j));
        }).start();
    }

    private void tellLink(String json) {
        synchronized (MainActivity.class) { pending = json; }
        // страница взяла ответ — он больше не ждёт; не загрузилась — возьмёт сама (takeLink)
        web.evaluateJavascript("window.rmPush&&window.rmLinkReady?(rmPush('link'," + json + "),1):0", r -> {
            if ("1".equals(r)) synchronized (MainActivity.class) { if (json.equals(pending)) pending = null; }
        });
    }

    // или — или: окно приложения на экране — кружка и текста поверх экрана нет
    @Override
    protected void onStart() {
        super.onStart();
        OverlayService.appShown(true);
    }

    @Override
    protected void onStop() {
        OverlayService.appShown(false);
        super.onStop();
    }

    @Override
    protected void onResume() {
        super.onResume();
        // вернулся из настроек: доступ к музыке выдан — подключиться; окно поверх экрана разрешено — включить
        Hub.get(this).connect();
        if (Bridge.wantOverlay && Settings.canDrawOverlays(this)) {
            Bridge.startOverlay(this);
            if (Bridge.wantDesktop) { Bridge.wantDesktop = false; moveTaskToBack(true); }
        }
        else Bridge.resumeOverlay(this);
    }

    // ---- файл библиотеки: выгрузить / загрузить (Android спрашивает, где) ----
    private static final int SAVE = 7, OPEN = 8, PACK_SAVE = 9, PACK_OPEN = 10;
    private String toSave;

    void saveFile(String name, String text) {
        toSave = text;
        startActivityForResult(new android.content.Intent(android.content.Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(android.content.Intent.CATEGORY_OPENABLE).setType("application/json")
                .putExtra(android.content.Intent.EXTRA_TITLE, name), SAVE);
    }

    void openFile() {
        startActivityForResult(new android.content.Intent(android.content.Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(android.content.Intent.CATEGORY_OPENABLE).setType("*/*"), OPEN);
    }

    // ---- голоса и переводы: файл на сотни МБ — окно пишет и читает его кусками (Bridge.packWrite / packRead) ----
    private static java.io.OutputStream packOut;
    private static java.io.InputStream packIn;

    void packSave(String name) {
        startActivityForResult(new android.content.Intent(android.content.Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(android.content.Intent.CATEGORY_OPENABLE).setType("application/octet-stream")
                .putExtra(android.content.Intent.EXTRA_TITLE, name), PACK_SAVE);
    }

    void packOpen() {
        startActivityForResult(new android.content.Intent(android.content.Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(android.content.Intent.CATEGORY_OPENABLE).setType("*/*"), PACK_OPEN);
    }

    static synchronized boolean packWrite(String b64) {
        if (packOut == null) return false;
        try { packOut.write(android.util.Base64.decode(b64, android.util.Base64.DEFAULT)); return true; }
        catch (java.io.IOException e) { packClose(); return false; }
    }

    /** следующие max байт (меньше — конец файла) base64; "" — файл кончился */
    static synchronized String packRead(int max) {
        if (packIn == null) return "";
        try {
            byte[] buf = new byte[max];
            int got = 0;
            for (int n; got < max && (n = packIn.read(buf, got, max - got)) > 0; ) got += n;
            return got == 0 ? "" : android.util.Base64.encodeToString(buf, 0, got, android.util.Base64.NO_WRAP);
        } catch (java.io.IOException e) { packClose(); return ""; }
    }

    static synchronized void packClose() {
        try { if (packOut != null) packOut.close(); } catch (java.io.IOException ignored) { }
        try { if (packIn != null) packIn.close(); } catch (java.io.IOException ignored) { }
        packOut = null;
        packIn = null;
    }

    @Override
    protected void onActivityResult(int code, int result, android.content.Intent data) {
        super.onActivityResult(code, result, data);
        android.net.Uri uri = data == null ? null : data.getData();
        if (result != RESULT_OK || uri == null) { toSave = null; return; }
        try {
            if (code == PACK_SAVE || code == PACK_OPEN) {
                packClose();
                synchronized (MainActivity.class) {
                    if (code == PACK_SAVE) packOut = new java.io.BufferedOutputStream(getContentResolver().openOutputStream(uri, "wt"), 1 << 20);
                    else packIn = new java.io.BufferedInputStream(getContentResolver().openInputStream(uri), 1 << 20);
                }
                tellFile(code == PACK_SAVE ? "{\"pack\":\"write\"}" : "{\"pack\":\"read\"}");
            } else if (code == SAVE && toSave != null) {
                try (java.io.OutputStream o = getContentResolver().openOutputStream(uri, "wt")) { o.write(toSave.getBytes(java.nio.charset.StandardCharsets.UTF_8)); }
                toSave = null;
                tellFile("{\"saved\":true}");
            } else if (code == OPEN) {
                java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream();
                try (java.io.InputStream in = getContentResolver().openInputStream(uri)) {
                    byte[] buf = new byte[65536];
                    for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
                }
                tellFile(new org.json.JSONObject().put("text", b.toString("UTF-8")).toString());
            }
        } catch (Exception e) {
            tellFile("{\"error\":" + org.json.JSONObject.quote(String.valueOf(e.getMessage())) + "}");
        }
    }

    private void tellFile(String json) {
        web.evaluateJavascript("window.rmPush&&rmPush('file'," + json + ")", null);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        Web.drop(web);
        super.onDestroy();
    }
}
