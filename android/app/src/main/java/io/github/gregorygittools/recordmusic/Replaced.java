package io.github.gregorygittools.recordmusic;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Приложение обновилось: Android при установке останавливает окно поверх экрана (а с ним и голос перевода) —
 * было включено, включить снова, не дожидаясь, пока откроют приложение
 */
public class Replaced extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent i) {
        if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(i.getAction())) Bridge.resumeOverlay(c.getApplicationContext());
    }
}
