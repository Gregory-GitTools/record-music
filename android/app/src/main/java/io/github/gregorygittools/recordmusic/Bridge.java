package io.github.gregorygittools.recordmusic;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.webkit.JavascriptInterface;

import org.json.JSONObject;

/** window.RM для страниц (www/core/bridge.js) */
final class Bridge {
    private final Context ctx;
    private final Hub hub;
    /** включить текст поверх экрана, как только выдано разрешение (MainActivity.onResume) */
    static volatile boolean wantOverlay;
    /** после разрешения ещё и уйти на рабочий стол (кнопка-нотка в окне) */
    static volatile boolean wantDesktop;

    Bridge(Context ctx) {
        this.ctx = ctx;
        hub = Hub.get(ctx);
    }

    @JavascriptInterface public String state() { hub.recheck(); return hub.state(); }
    @JavascriptInterface public void control(String what, double ms) { hub.main.post(() -> hub.control(what, ms)); }
    @JavascriptInterface public String getSettings() { return hub.settings(); }
    @JavascriptInterface public void setSettings(String json) { hub.setSettings(json); }
    @JavascriptInterface public void translated(String key) { hub.broadcast("translated", JSONObject.quote(key)); }
    @JavascriptInterface public void tell(String json) {
        try { hub.broadcast("tell", new JSONObject(json).toString()); } catch (org.json.JSONException ignored) { }
    }
    /** очередь плеера (плейлист): [{title, artist, duration}] */
    @JavascriptInterface public String queue() { return hub.queue(); }
    /** библиотека в файл: выбор, куда сохранить (окно приложения) */
    @JavascriptInterface public void saveFile(String name, String text) {
        if (ctx instanceof MainActivity) hub.main.post(() -> ((MainActivity) ctx).saveFile(name, text));
    }
    /** файл библиотеки: выбор файла, текст придёт в rmPush("file", …) */
    @JavascriptInterface public void openFile() {
        if (ctx instanceof MainActivity) hub.main.post(() -> ((MainActivity) ctx).openFile());
    }
    /** голоса и переводы в файл и из файла (окно «Языки»): большой файл — кусками base64; файл выбран — rmPush("file", {pack}) */
    @JavascriptInterface public void packSave(String name) {
        if (ctx instanceof MainActivity) hub.main.post(() -> ((MainActivity) ctx).packSave(name));
    }
    @JavascriptInterface public void packOpen() {
        if (ctx instanceof MainActivity) hub.main.post(() -> ((MainActivity) ctx).packOpen());
    }
    @JavascriptInterface public boolean packWrite(String b64) { return MainActivity.packWrite(b64); }
    @JavascriptInterface public String packRead(int max) { return MainActivity.packRead(max); }
    @JavascriptInterface public void packClose() { MainActivity.packClose(); }
    /** плейлист по ссылке: прочитать список песен, ответ — rmPush("link", …) (окно приложения) */
    @JavascriptInterface public void readLink(String link) {
        if (ctx instanceof MainActivity) hub.main.post(() -> ((MainActivity) ctx).readLink(link));
    }
    /** ссылка на плейлист из буфера обмена → readLink; нет ссылки — "" */
    @JavascriptInterface public String pasteLink() {
        android.content.ClipboardManager cb = (android.content.ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
        android.content.ClipData c = cb == null ? null : cb.getPrimaryClip();
        String link = c == null || c.getItemCount() == 0 ? null : Links.find(String.valueOf(c.getItemAt(0).coerceToText(ctx)));
        if (link == null) return "";
        readLink(link);
        return link;
    }
    /** ответ про плейлист, пришедший до того, как страница загрузилась (поделились — приложение только открылось) */
    @JavascriptInterface public String takeLink() { return MainActivity.takeLink(); }
    @JavascriptInterface public void openAccess() { hub.openAccess(); }
    /** «Поделиться»: выбор, куда отправить (мессенджер, почта…) */
    @JavascriptInterface public void share(String text) {
        Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
        ctx.startActivity(Intent.createChooser(send, "Record Music").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }
    @JavascriptInterface public void openPlayer(String which) { hub.openPlayer(which); }
    @JavascriptInterface public void search(String q) { hub.search(q); }
    @JavascriptInterface public String players() { return hub.players(); }
    @JavascriptInterface public String ttsVoices(String lang) { return Voice.get(ctx).voices(lang); }
    @JavascriptInterface public void voiceCues(String json) { Voice.get(ctx).cues(json); }
    @JavascriptInterface public void voiceClip(String sig, int k, String b64) { Voice.get(ctx).clip(sig, k, b64); }
    @JavascriptInterface public void voiceSay(String text, String lang) { Voice.get(ctx).sample(text, lang); }
    @JavascriptInterface public void voicePlay(String b64) { Voice.get(ctx).sampleClip(b64); }
    @JavascriptInterface public String update() { return Updater.get(ctx).status(); }
    @JavascriptInterface public void checkUpdate() { Updater.get(ctx).check(); }
    @JavascriptInterface public void installUpdate() { Updater.get(ctx).install(); }
    @JavascriptInterface public boolean overlayOn() { return OverlayService.running; }
    /** где нотка — тексту «у нотки» (overlay.html) */
    @JavascriptInterface public String bubble() { return OverlayService.where(); }
    /** нотка через «Специальные возможности» — без предупреждения Android в шторке */
    @JavascriptInterface public boolean quietOn() { return Access.me != null; }
    @JavascriptInterface public void openQuiet() { hub.main.post(hub::openAccessibility); }

    /** нотка в окне: окно уходит, нотка и текст — поверх рабочего стола */
    @JavascriptInterface
    public void toDesktop() {
        hub.main.post(() -> {
            if (!Settings.canDrawOverlays(ctx)) wantDesktop = true;
            overlay(true);
            if (Settings.canDrawOverlays(ctx) && ctx instanceof Activity) ((Activity) ctx).moveTaskToBack(true);
        });
    }

    @JavascriptInterface
    public void overlay(boolean on) {
        hub.main.post(() -> {
            hub.setFlag("overlay", on); // запомнить: после обновления приложения окно включится само
            if (!on) { ctx.stopService(new Intent(ctx, OverlayService.class)); return; }
            if (!Settings.canDrawOverlays(ctx)) {
                wantOverlay = true;
                ctx.startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + ctx.getPackageName()))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                return;
            }
            startOverlay(ctx);
        });
    }

    // окно поверх экрана было включено, а сейчас не работает (приложение обновилось) — включить снова.
    // Не записано (до 1.8) — включено, если окну поверх экрана разрешено: это разрешение дают, только включая его
    static void resumeOverlay(Context ctx) {
        Hub h = Hub.get(ctx);
        if (h.flag("overlay", true) && !h.flag("closed", false) && !OverlayService.running && Settings.canDrawOverlays(ctx)) startOverlay(ctx);
    }

    static void startOverlay(Context ctx) {
        wantOverlay = false;
        // строка в шторке — с ней текст поверх экрана можно выключить из любого места
        if (Build.VERSION.SDK_INT >= 33 && ctx instanceof Activity
                && ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            ((Activity) ctx).requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
        ctx.startForegroundService(new Intent(ctx, OverlayService.class));
    }
}
