package io.github.gregorygittools.recordmusic;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.hardware.input.InputManager;
import android.os.Build;
import android.os.IBinder;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowManager;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.RemoteViews;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Текст поверх экрана: прозрачное окно с www/overlay.html над любым приложением (видео YouTube Music, картинка),
 * касания проходят сквозь него. Кружок с нотой — играть/пауза (касание; светится, пока играет), окно приложения
 * (двойное касание), передвинуть (удержание — сразу корзина внизу: поднёс — крышка открылась, отпустил —
 * приложение закрылось). Нотка не уходит за край экрана; текст «у нотки» ездит за ней.
 * Или — или: пока открыто окно приложения, кружка и текста поверх экрана нет (служба работает дальше: переводит
 * и даёт реплики голосу). В шторке и на закрытом экране — панель значками: назад, играть/пауза, стоп, дальше,
 * закрыть приложение
 */
public class OverlayService extends Service {
    static volatile boolean running;
    private static OverlayService me;
    private static boolean appOnScreen; // окно приложения открыто — кружок и текст спрятаны
    private static boolean shadeOpen; // шторка открыта, а окна — через Access (поверх неё): спрятаны
    private static final String CH = "panel";
    private static final String PREV = "prev", PLAY = "play", STOP = "stop", NEXT = "next", CLOSE = "close";

    private WindowManager wm;
    private int type = WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY;
    private WindowManager.LayoutParams webLp;
    private WebView web;
    private ImageView bubble, trash;
    // окно корзины и через кого добавлено (Access или своё): убирается тем же, даже если ещё не нарисовано
    private View trashFrame;
    private WindowManager trashWm;
    private WindowManager.LayoutParams bubbleLp;
    private Hub hub;
    private SharedPreferences pos;
    private final Runnable onSettings = this::refresh;
    private final Runnable onState = this::refresh;
    private boolean lit, near;
    private int taps; // касаний подряд: решает, когда пауза между ними дольше двойного касания
    private String shownPanel = "";

    @Override public IBinder onBind(Intent i) { return null; }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        me = this;
        hub = Hub.get(this);
        pos = getSharedPreferences("bubble", MODE_PRIVATE);
        windows();
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.deleteNotificationChannel("overlay"); // до 1.9: тихая строка, свёрнутая внизу шторки
        // обычная важность — панель не сворачивается; без звука и дрожи
        NotificationChannel ch = new NotificationChannel(CH, "Панель плеера", NotificationManager.IMPORTANCE_DEFAULT);
        ch.setSound(null, null);
        ch.enableVibration(false);
        ch.setShowBadge(false);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(ch);
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(1, notification());
        addText();
        addBubble();
        place();
        hub.watchSettings(onSettings);
        hub.watchState(onState);
        hub.push();
    }

    @Override
    public int onStartCommand(Intent i, int flags, int id) {
        String a = i == null ? null : i.getAction();
        if (PREV.equals(a)) hub.control("prev", 0);
        else if (PLAY.equals(a)) hub.control("toggle", 0);
        else if (STOP.equals(a)) hub.control("stop", 0);
        else if (NEXT.equals(a)) hub.control("next", 0);
        else if (CLOSE.equals(a)) close(this);
        return START_NOT_STICKY;
    }

    /** закрыть приложение: корзина или ✕ в панели. Откроют приложение снова — кружок вернётся */
    static void close(Context c) {
        Hub h = Hub.get(c);
        h.setFlag("closed", true);
        c.stopService(new Intent(c, OverlayService.class));
        MainActivity.finishAll();
    }

    /** окно приложения открылось / ушло: или оно, или кружок с текстом поверх экрана */
    static void appShown(boolean on) {
        appOnScreen = on;
        if (me == null) return;
        me.place();
        // окно ушло — панель в шторке рисуется заново (разрешение на уведомления могли дать, пока оно было открыто)
        if (!on) { me.shownPanel = ""; me.refresh(); }
    }

    // окна — через «Специальные возможности» (Access), если они включены: тогда Android не вешает в шторке
    // предупреждение «поверх других приложений» (Грегори 2026-12-31: «возможно побороть вторую панель?»)
    private void windows() {
        Access a = Access.me;
        wm = (a != null ? (Context) a : this).getSystemService(WindowManager.class);
        type = a != null ? WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY : WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY;
    }

    /** «Специальные возможности» включили или выключили — окна заново, другим способом */
    static void reattach() {
        OverlayService s = me;
        if (s == null) return;
        s.hub.main.post(() -> {
            if (me != s) return;
            s.hideTrash();
            if (s.bubble != null) s.wm.removeViewImmediate(s.bubble);
            if (s.web != null) s.wm.removeViewImmediate(s.web);
            s.windows();
            if (s.web != null) { s.webLp.type = s.type; s.wm.addView(s.web, s.webLp); }
            if (s.bubble != null) { s.bubbleLp.type = s.type; s.wm.addView(s.bubble, s.bubbleLp); }
        });
    }

    /** шторка открылась / закрылась (Access) */
    static void covered(boolean on) {
        if (shadeOpen == on) return;
        shadeOpen = on;
        if (me != null) me.hub.main.post(() -> { if (me != null) me.place(); });
    }

    private void place() {
        boolean hide = appOnScreen || shadeOpen;
        if (bubble != null) bubble.setVisibility(hide ? View.GONE : View.VISIBLE);
        if (hide) hideTrash(); // кружок спрятали посреди перетаскивания — отпускания не будет
        // текст — невидимый, а не убранный: страница продолжает переводить и давать реплики голосу
        if (web != null) web.setVisibility(hide ? View.INVISIBLE : View.VISIBLE);
    }

    private void addText() {
        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
                type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                        | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT);
        // Android 12+: сквозь окно другого приложения касания проходят, только если оно не плотнее 0,8
        float alpha = 0.8f;
        if (Build.VERSION.SDK_INT >= 31) alpha = Math.min(alpha, getSystemService(InputManager.class).getMaximumObscuringOpacityForTouch());
        lp.alpha = alpha;
        if (Build.VERSION.SDK_INT >= 28) lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        web = Web.make(this, "overlay.html", new Bridge(this));
        web.setBackgroundColor(Color.TRANSPARENT);
        webLp = lp;
        wm.addView(web, lp);
    }

    private GradientDrawable circle(String fill) {
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(Color.parseColor(fill));
        bg.setStroke(Math.max(1, Math.round(getResources().getDisplayMetrics().density)), Color.parseColor("#44444d"));
        return bg;
    }

    @SuppressLint("ClickableViewAccessibility")
    private void addBubble() {
        DisplayMetrics dm = getResources().getDisplayMetrics();
        int size = Math.round(48 * dm.density);
        bubble = new ImageView(this);
        bubble.setImageResource(R.drawable.ic_note);
        int pad = Math.round(10 * dm.density);
        bubble.setPadding(pad, pad, pad, pad);
        bubble.setContentDescription("Играть");
        // координаты — от угла экрана (как у окна текста): текст у нотки знает, где она
        bubbleLp = new WindowManager.LayoutParams(size, size, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT);
        bubbleLp.gravity = Gravity.TOP | Gravity.START;
        bubbleLp.x = pos.getInt("x", dm.widthPixels - size - Math.round(8 * dm.density));
        bubbleLp.y = pos.getInt("y", dm.heightPixels * 2 / 5);
        int slop = ViewConfiguration.get(this).getScaledTouchSlop();
        long longMs = ViewConfiguration.getLongPressTimeout();
        // удержание — всегда перетаскивание, корзина сразу, даже если кружок ещё не сдвинули
        Runnable hold = () -> {
            if (!(bubble.getTag() instanceof float[]) || ((float[]) bubble.getTag()).length != 4) return;
            float[] s = (float[]) bubble.getTag();
            bubble.setTag(new float[]{s[0], s[1], s[2], s[3], 1});
            bubble.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
            showTrash();
        };
        // касание — играть/пауза, двойное — окно с текстом (без перемотки: её путали с закрытием)
        long twice = ViewConfiguration.getDoubleTapTimeout();
        Runnable tap = () -> { taps = 0; hub.control("toggle", 0); };
        bubble.setOnTouchListener((v, e) -> {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    hideTrash(); // осталась от прошлого касания, которое оборвалось без отпускания
                    v.setTag(new float[]{e.getRawX(), e.getRawY(), bubbleLp.x, bubbleLp.y});
                    v.postDelayed(hold, longMs);
                    return true;
                case MotionEvent.ACTION_MOVE: {
                    if (!(v.getTag() instanceof float[])) return true;
                    float[] s = (float[]) v.getTag();
                    float dx = e.getRawX() - s[0], dy = e.getRawY() - s[1];
                    if (s.length == 4 && Math.hypot(dx, dy) < slop) return true;
                    if (s.length == 4) { v.removeCallbacks(hold); v.setTag(new float[]{s[0], s[1], s[2], s[3], 1}); showTrash(); }
                    bubbleLp.x = Math.round(s[2] + dx);
                    bubbleLp.y = Math.round(s[3] + dy);
                    clamp();
                    wm.updateViewLayout(v, bubbleLp);
                    tellBubble();
                    nearTrash(e.getRawX(), e.getRawY());
                    return true;
                }
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    v.removeCallbacks(hold);
                    Object t = v.getTag();
                    v.setTag(null);
                    boolean drop = near && e.getActionMasked() == MotionEvent.ACTION_UP;
                    hideTrash(); // при любом отпускании — даже если касание не считалось перетаскиванием
                    if (t instanceof float[] && ((float[]) t).length == 5) {
                        if (drop) { close(this); return true; }
                        tellBubble();
                        pos.edit().putInt("x", bubbleLp.x).putInt("y", bubbleLp.y).apply();
                    } else if (t instanceof float[] && e.getActionMasked() == MotionEvent.ACTION_UP) {
                        v.removeCallbacks(tap);
                        if (++taps == 2) { taps = 0; hub.openApp(); } else v.postDelayed(tap, twice);
                    }
                    return true;
            }
            return false;
        });
        clamp();
        wm.addView(bubble, bubbleLp);
        refresh();
    }

    // нотка всегда целиком на экране — не заходит под край, строку состояния и кнопки внизу
    private void clamp() {
        int size = bubbleLp.width;
        int left = 0, top = 0, right, bottom;
        if (Build.VERSION.SDK_INT >= 30) {
            android.view.WindowMetrics m = wm.getCurrentWindowMetrics();
            android.graphics.Insets in = m.getWindowInsets().getInsetsIgnoringVisibility(
                    android.view.WindowInsets.Type.systemBars() | android.view.WindowInsets.Type.displayCutout());
            left = in.left; top = in.top;
            right = m.getBounds().width() - in.right; bottom = m.getBounds().height() - in.bottom;
        } else {
            DisplayMetrics dm = getResources().getDisplayMetrics();
            right = dm.widthPixels; bottom = dm.heightPixels;
        }
        bubbleLp.x = Math.max(left, Math.min(right - size, bubbleLp.x));
        bubbleLp.y = Math.max(top, Math.min(bottom - size, bubbleLp.y));
    }

    // текст у нотки: где она, в CSS px окна текста
    static String where() {
        OverlayService s = me;
        if (s == null || s.bubbleLp == null) return "";
        float d = s.getResources().getDisplayMetrics().density;
        // окно текста не всегда от угла экрана (на эмуляторе — ниже строки состояния): от его угла
        int[] w = new int[2];
        if (s.web != null && s.web.isAttachedToWindow()) s.web.getLocationOnScreen(w);
        return ((s.bubbleLp.x - w[0]) / d) + "," + ((s.bubbleLp.y - w[1]) / d) + "," + (s.bubbleLp.width / d);
    }

    private void tellBubble() {
        if (web != null) web.evaluateJavascript("window.rmBubble && rmBubble(" + where() + ")", null);
    }

    // повернули экран (в машине) — нотка снова на экране, текст — за ней
    @Override
    public void onConfigurationChanged(android.content.res.Configuration c) {
        super.onConfigurationChanged(c);
        if (bubble == null) return;
        bubble.postDelayed(() -> {
            if (bubble == null || !bubble.isAttachedToWindow()) return;
            clamp();
            wm.updateViewLayout(bubble, bubbleLp);
            tellBubble();
        }, 300);
    }

    // ---- корзина: появляется, пока кружок тянут ----
    private void showTrash() {
        if (trash != null) return;
        DisplayMetrics dm = getResources().getDisplayMetrics();
        // окно с запасом: увеличенная (×1.25) корзина не обрезается его краями
        int size = Math.round(60 * dm.density), box = Math.round(80 * dm.density), pad = Math.round(10 * dm.density);
        trash = new ImageView(this);
        trash.setImageResource(R.drawable.ic_trash);
        trash.setPadding(pad, pad, pad, pad); // без кружка под ней: белая с тёмным кантом — видна на любом фоне
        FrameLayout frame = new FrameLayout(this);
        frame.addView(trash, new FrameLayout.LayoutParams(size, size, Gravity.CENTER));
        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(box, box, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE, PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
        lp.y = Math.round(46 * dm.density);
        near = false;
        wm.addView(frame, lp);
        trashFrame = frame;
        trashWm = wm;
    }

    // палец рядом с корзиной — крышка открыта, корзина крупнее, без красного
    private void nearTrash(float x, float y) {
        if (trash == null || !trash.isAttachedToWindow()) return;
        int[] at = new int[2];
        trash.getLocationOnScreen(at);
        float cx = at[0] + trash.getWidth() / 2f, cy = at[1] + trash.getHeight() / 2f;
        boolean n = Math.hypot(x - cx, y - cy) < 90 * getResources().getDisplayMetrics().density;
        if (n == near) return;
        near = n;
        trash.setImageResource(n ? R.drawable.ic_trash_open : R.drawable.ic_trash);
        trash.animate().scaleX(n ? 1.25f : 1f).scaleY(n ? 1.25f : 1f).setDuration(120).start();
    }

    // убрать окно корзины. Прежде проверялось isAttachedToWindow(): отпустили сразу после появления корзины
    // (окно добавлено, но ещё не нарисовано) — окно не убиралось и висело, пока жив процесс (его держит Access)
    private void hideTrash() {
        trash = null;
        near = false;
        if (trashFrame == null) return;
        try { trashWm.removeViewImmediate(trashFrame); } catch (IllegalArgumentException ignored) { /* уже убрано */ }
        trashFrame = null;
        trashWm = null;
    }

    private void refresh() {
        paintBubble();
        // панель — заново, только когда в ней что-то поменялось (песня, играет / пауза, текст показан)
        String[] song = song();
        boolean playing = hub.now()[1] == 1;
        String sig = song[0] + "|" + song[1] + "|" + playing;
        if (sig.equals(shownPanel)) return;
        shownPanel = sig;
        getSystemService(NotificationManager.class).notify(1, notification());
    }

    // кружок светится, пока музыка играет (правило Atlas: включённое — заливка --active, выключенное — нет)
    private void paintBubble() {
        if (bubble == null) return;
        boolean on = hub.now()[1] == 1;
        if (on == lit && bubble.getBackground() != null) return;
        lit = on;
        bubble.setBackground(circle(on ? "#2f4a6e" : "#26262c"));
        bubble.setContentDescription(on ? "Пауза" : "Играть");
    }

    private String[] song() {
        try {
            JSONObject o = new JSONObject(hub.state());
            return new String[]{o.optString("title", ""), o.optString("artist", "")};
        } catch (JSONException e) { return new String[]{"", ""}; }
    }

    private PendingIntent tap(String what, int code) {
        return PendingIntent.getService(this, code, new Intent(this, OverlayService.class).setAction(what), PendingIntent.FLAG_IMMUTABLE);
    }

    // значки панели: свои кнопки, а не действия уведомления — Android не прячет их, даже свернув панель
    private RemoteViews panel(int layout, boolean playing) {
        RemoteViews v = new RemoteViews(getPackageName(), layout);
        v.setImageViewResource(R.id.b_play, playing ? R.drawable.ic_pause : R.drawable.ic_play);
        v.setOnClickPendingIntent(R.id.b_prev, tap(PREV, 1));
        v.setOnClickPendingIntent(R.id.b_play, tap(PLAY, 2));
        v.setOnClickPendingIntent(R.id.b_stop, tap(STOP, 3));
        v.setOnClickPendingIntent(R.id.b_next, tap(NEXT, 4));
        v.setOnClickPendingIntent(R.id.b_close, tap(CLOSE, 5));
        return v;
    }

    // панель значками (MediaStyle — кнопки без надписей, видны и в свёрнутой панели и на закрытом экране):
    // назад, играть/пауза, дальше, текст поверх экрана, закрыть приложение
    private Notification notification() {
        String[] song = song();
        boolean playing = hub.now()[1] == 1;
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(this, CH)
                .setSmallIcon(R.drawable.ic_note)
                .setContentTitle(song[0].isEmpty() ? "Record Music" : song[0])
                .setContentText(song[1])
                .setContentIntent(open)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setCategory(Notification.CATEGORY_TRANSPORT);
        // «живое уведомление» Android 16 (1.13) не сворачивалось, но в нём не больше трёх мелких кнопок — без стопа и
        // закрытия (Грегори 2026-12-31: «с кнопками просто беда»). Своя разметка: в свёрнутой панели те же пять значков
        RemoteViews big = panel(R.layout.panel_big, playing);
        big.setTextViewText(R.id.p_title, song[0].isEmpty() ? "Record Music" : song[0]);
        big.setTextViewText(R.id.p_artist, song[1]);
        return b.setCustomContentView(panel(R.layout.panel, playing))
                .setCustomBigContentView(big)
                .setCustomHeadsUpContentView(panel(R.layout.panel, playing))
                .setStyle(new Notification.DecoratedCustomViewStyle())
                .build();
    }

    @Override
    public void onDestroy() {
        running = false;
        if (me == this) me = null;
        hub.unwatchSettings(onSettings);
        hub.unwatchState(onState);
        Voice.get(this).stop();
        hideTrash();
        if (bubble != null) wm.removeView(bubble);
        if (web != null) { wm.removeView(web); Web.drop(web); }
        super.onDestroy();
    }
}
