package io.github.gregorygittools.recordmusic;

import android.content.ComponentName;
import android.service.notification.NotificationListenerService;

/**
 * Доступ к уведомлениям — только ради списка играющих плееров (MediaSessionManager.getActiveSessions):
 * сами уведомления приложение не читает
 */
public class Listener extends NotificationListenerService {
    @Override public void onListenerConnected() { Hub.get(this).connect(); }

    @Override public void onListenerDisconnected() {
        requestRebind(new ComponentName(this, Listener.class));
    }
}
