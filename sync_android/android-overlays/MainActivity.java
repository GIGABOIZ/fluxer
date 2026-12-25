package cv.synchat.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;
import android.os.Bundle;
import android.view.Display;
import android.view.Window;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;

/**
 * SYNC Android entry activity.
 * - Requests the highest supported display refresh rate (60Hz/90Hz/120Hz) while respecting OS settings.
 * - Registers dedicated notification channels for Messages, Mentions, and Incoming Voice Calls.
 */
public class MainActivity extends BridgeActivity {
    public static final String CHANNEL_MESSAGES = "sync_messages";
    public static final String CHANNEL_MENTIONS = "sync_mentions";
    public static final String CHANNEL_CALLS = "sync_calls";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        enableHighRefreshRate();
        createNotificationChannels();
    }

    private void enableHighRefreshRate() {
        Window window = getWindow();
        if (window == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return;
        }
        Display display = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
            ? getDisplay()
            : getWindowManager().getDefaultDisplay();
        if (display == null) {
            return;
        }
        Display.Mode[] modes = display.getSupportedModes();
        Display.Mode current = display.getMode();
        Display.Mode best = current;
        for (Display.Mode mode : modes) {
            if (mode.getPhysicalWidth() == current.getPhysicalWidth()
                && mode.getPhysicalHeight() == current.getPhysicalHeight()
                && mode.getRefreshRate() > best.getRefreshRate()) {
                best = mode;
            }
        }
        WindowManager.LayoutParams params = window.getAttributes();
        params.preferredDisplayModeId = best.getModeId();
        window.setAttributes(params);
    }

    private void createNotificationChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) {
            return;
        }

        NotificationChannel messages = new NotificationChannel(
            CHANNEL_MESSAGES,
            "Direct Messages & Chat",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        messages.setDescription("New direct messages and channel updates");

        NotificationChannel mentions = new NotificationChannel(
            CHANNEL_MENTIONS,
            "Mentions & Friend Requests",
            NotificationManager.IMPORTANCE_HIGH
        );
        mentions.setDescription("Direct mentions, replies, and friend requests");

        NotificationChannel calls = new NotificationChannel(
            CHANNEL_CALLS,
            "Incoming Voice Calls",
            NotificationManager.IMPORTANCE_HIGH
        );
        calls.setDescription("Incoming voice and group call alerts");
        calls.enableVibration(true);
        calls.setLockscreenVisibility(android.app.Notification.VISIBILITY_PUBLIC);
        calls.setSound(
            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
            new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
        );

        manager.createNotificationChannel(messages);
        manager.createNotificationChannel(mentions);
        manager.createNotificationChannel(calls);
    }
}
