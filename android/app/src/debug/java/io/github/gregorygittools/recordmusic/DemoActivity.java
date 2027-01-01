package io.github.gregorygittools.recordmusic;

import android.app.Activity;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Bundle;
import android.os.SystemClock;

/**
 * Отладка на эмуляторе: «играет» сессия с песней (без звука) — как будто YouTube Music.
 * adb shell am start -n io.github.gregorygittools.recordmusic/.DemoActivity --es title "Yesterday" --es artist "The Beatles" --el ms 125000
 * Плейлист (очередь плеера): --es queue "Queen - Bohemian Rhapsody;ABBA - Dancing Queen"
 */
public class DemoActivity extends Activity {
    private static MediaSession session;
    private static long pos;
    private static boolean playing;
    private static long setAt;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        if (session == null) {
            session = new MediaSession(getApplicationContext(), "demo");
            session.setCallback(new MediaSession.Callback() {
                @Override public void onPlay() { set(true, now()); }
                @Override public void onPause() { set(false, now()); }
                @Override public void onSeekTo(long ms) { set(playing, ms); }
                @Override public void onSkipToPrevious() { set(playing, 0); }
                @Override public void onSkipToNext() { set(playing, 0); }
            });
            session.setActive(true);
        }
        String title = getIntent().getStringExtra("title");
        String artist = getIntent().getStringExtra("artist");
        session.setMetadata(new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title == null ? "Yesterday" : title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, artist == null ? "The Beatles" : artist)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, getIntent().getLongExtra("ms", 125000))
                .build());
        String queue = getIntent().getStringExtra("queue");
        if (queue != null) {
            java.util.List<MediaSession.QueueItem> q = new java.util.ArrayList<>();
            long id = 0;
            for (String x : queue.split(";")) {
                String[] p = x.split(" - ", 2);
                q.add(new MediaSession.QueueItem(new android.media.MediaDescription.Builder()
                        .setTitle(p.length > 1 ? p[1] : p[0]).setSubtitle(p.length > 1 ? p[0] : "").build(), id++));
            }
            session.setQueue(q);
        }
        set(true, getIntent().getLongExtra("at", 0));
        finish();
    }

    private static long now() { return playing ? pos + SystemClock.elapsedRealtime() - setAt : pos; }

    private static void set(boolean play, long ms) {
        playing = play;
        pos = ms;
        setAt = SystemClock.elapsedRealtime();
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_SEEK_TO
                        | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS)
                .setState(play ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, ms, play ? 1f : 0f, SystemClock.elapsedRealtime())
                .build());
    }
}
