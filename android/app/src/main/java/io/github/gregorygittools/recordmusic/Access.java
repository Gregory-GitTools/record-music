package io.github.gregorygittools.recordmusic;

import android.accessibilityservice.AccessibilityService;
import android.content.Intent;
import android.graphics.Rect;
import android.util.DisplayMetrics;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityWindowInfo;

/**
 * «Специальные возможности» — только ради окон: нотка и текст поверх экрана рисуются окнами этой службы
 * (TYPE_ACCESSIBILITY_OVERLAY), и Android не показывает в шторке «Record Music: поверх других приложений».
 * Смотрит только, какие окна открыты (шторка), текст с экрана не читает
 */
public class Access extends AccessibilityService {
    static volatile Access me;

    @Override
    protected void onServiceConnected() {
        me = this;
        OverlayService.reattach();
    }

    // окна этой службы — поверх и шторки: пока шторка (или закрытый экран) открыта, нотки и текста нет.
    // Шторка — системное окно во весь экран (закрыта — только строка состояния сверху); с экрана ничего не читаем
    @Override
    public void onAccessibilityEvent(AccessibilityEvent e) {
        boolean covered = false;
        Rect r = new Rect();
        DisplayMetrics dm = getResources().getDisplayMetrics();
        for (AccessibilityWindowInfo w : getWindows()) {
            if (w.getType() != AccessibilityWindowInfo.TYPE_SYSTEM) continue;
            w.getBoundsInScreen(r);
            if (r.height() > Math.max(dm.widthPixels, dm.heightPixels) / 3 && r.width() > Math.min(dm.widthPixels, dm.heightPixels) / 2) covered = true;
        }
        OverlayService.covered(covered);
    }

    @Override public void onInterrupt() { }

    @Override
    public boolean onUnbind(Intent i) {
        me = null;
        OverlayService.covered(false);
        OverlayService.reattach();
        return super.onUnbind(i);
    }
}
