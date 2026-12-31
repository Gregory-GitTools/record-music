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
