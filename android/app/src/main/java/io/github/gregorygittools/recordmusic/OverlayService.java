package io.github.gregorygittools.recordmusic;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.hardware.input.InputManager;
import android.os.SystemClock;
import android.os.Build;
import android.os.IBinder;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.ViewConfiguration;
import android.view.WindowManager;
import android.webkit.WebView;
import android.widget.ImageView;

/**
 * Текст поверх экрана: прозрачное окно с www/overlay.html над любым приложением (видео YouTube Music, картинка),
 * касания проходят сквозь него. Кружок с нотой — играть/пауза (касание; светится, пока играет), следующая
 * песня (двойное касание), открыть
 * приложение (долгое касание), передвинуть (тянуть). В шторке — «Спрятать»/«Показать» текст и «Выключить»
 */
public class OverlayService extends Service {
    static volatile boolean running;
    private static final String CH = "overlay";
    private static final String TOGGLE = "toggle", STOP = "stop", NEXT = "next";

    private WindowManager wm;
    private WebView web;
    private ImageView bubble;
    private WindowManager.LayoutParams bubbleLp;
    private Hub hub;
    private SharedPreferences pos;
    private final Runnable onSettings = this::refresh;
    private final Runnable onState = this::paintBubble;
    private boolean lit;
    private long tapAt; // первое касание ждёт второго

    @Override public IBinder onBind(Intent i) { return null; }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        hub = Hub.get(this);
        pos = getSharedPreferences("bubble", MODE_PRIVATE);
        wm = getSystemService(WindowManager.class);
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CH, "Текст поверх экрана", NotificationManager.IMPORTANCE_LOW));
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(1, notification());
        addText();
        addBubble();
        hub.watchSettings(onSettings);
        hub.watchState(onState);
        hub.push();
    }

    @Override
    public int onStartCommand(Intent i, int flags, int id) {
        String a = i == null ? null : i.getAction();
        if (TOGGLE.equals(a)) hub.setFlag("show", !hub.flag("show", true));
        else if (NEXT.equals(a)) hub.control("next", 0);
        else if (STOP.equals(a)) { hub.setFlag("overlay", false); stopSelf(); }
        return START_NOT_STICKY;
    }

    private void addText() {
        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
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
        wm.addView(web, lp);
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
        bubbleLp = new WindowManager.LayoutParams(size, size, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS, PixelFormat.TRANSLUCENT);
        bubbleLp.gravity = Gravity.TOP | Gravity.START;
        bubbleLp.x = pos.getInt("x", dm.widthPixels - size - Math.round(8 * dm.density));
        bubbleLp.y = pos.getInt("y", dm.heightPixels * 2 / 5);
        int slop = ViewConfiguration.get(this).getScaledTouchSlop();
        long longMs = ViewConfiguration.getLongPressTimeout();
        Runnable longPress = () -> { bubble.setTag("long"); hub.openApp(); };
        // касание — играть/пауза; второе касание вслед (двойное) — следующая песня
        long twice = ViewConfiguration.getDoubleTapTimeout();
        Runnable tap = () -> { tapAt = 0; hub.control("toggle", 0); };
        bubble.setOnTouchListener((v, e) -> {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    v.setTag(new float[]{e.getRawX(), e.getRawY(), bubbleLp.x, bubbleLp.y});
                    v.postDelayed(longPress, longMs);
                    return true;
                case MotionEvent.ACTION_MOVE: {
                    if (!(v.getTag() instanceof float[])) return true;
                    float[] s = (float[]) v.getTag();
                    float dx = e.getRawX() - s[0], dy = e.getRawY() - s[1];
                    if (s.length == 4 && Math.hypot(dx, dy) < slop) return true;
                    if (s.length == 4) { v.removeCallbacks(longPress); v.setTag(new float[]{s[0], s[1], s[2], s[3], 1}); }
                    bubbleLp.x = Math.round(s[2] + dx);
                    bubbleLp.y = Math.round(s[3] + dy);
                    wm.updateViewLayout(v, bubbleLp);
                    return true;
                }
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    v.removeCallbacks(longPress);
                    Object t = v.getTag();
                    if (t instanceof float[] && ((float[]) t).length == 5) pos.edit().putInt("x", bubbleLp.x).putInt("y", bubbleLp.y).apply();
                    else if (t instanceof float[] && e.getActionMasked() == MotionEvent.ACTION_UP) {
                        long now = SystemClock.uptimeMillis();
                        v.removeCallbacks(tap);
                        if (tapAt > 0 && now - tapAt <= twice) { tapAt = 0; hub.control("next", 0); }
                        else { tapAt = now; v.postDelayed(tap, twice); }
                    }
                    v.setTag(null);
                    return true;
            }
            return false;
        });
        wm.addView(bubble, bubbleLp);
        refresh();
    }

    private void refresh() {
        paintBubble();
        getSystemService(NotificationManager.class).notify(1, notification());
    }

    // кружок светится, пока музыка играет (правило Atlas: включённое — заливка --active, выключенное — нет)
    private void paintBubble() {
        if (bubble == null) return;
        boolean on = hub.now()[1] == 1;
        if (on == lit && bubble.getBackground() != null) return;
        lit = on;
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(Color.parseColor(on ? "#2f4a6e" : "#26262c"));
        bg.setStroke(Math.max(1, Math.round(getResources().getDisplayMetrics().density)), Color.parseColor("#44444d"));
        bubble.setBackground(bg);
        bubble.setContentDescription(on ? "Пауза" : "Играть");
    }

    private Notification notification() {
        boolean show = Hub.get(this).flag("show", true);
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent toggle = PendingIntent.getService(this, 1, new Intent(this, OverlayService.class).setAction(TOGGLE), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent next = PendingIntent.getService(this, 3, new Intent(this, OverlayService.class).setAction(NEXT), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 2, new Intent(this, OverlayService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CH)
                .setSmallIcon(R.drawable.ic_note)
                .setContentTitle("Текст поверх экрана")
                .setContentText(show ? "Показан" : "Спрятан")
                .setContentIntent(open)
                .setOngoing(true)
                .addAction(new Notification.Action.Builder(null, "Дальше", next).build())
                .addAction(new Notification.Action.Builder(null, show ? "Спрятать" : "Показать", toggle).build())
                .addAction(new Notification.Action.Builder(null, "Выключить", stop).build())
                .build();
    }

    @Override
    public void onDestroy() {
        running = false;
        hub.unwatchSettings(onSettings);
        hub.unwatchState(onState);
        Voice.get(this).stop();
        if (bubble != null) wm.removeView(bubble);
        if (web != null) { wm.removeView(web); Web.drop(web); }
        super.onDestroy();
    }
}
