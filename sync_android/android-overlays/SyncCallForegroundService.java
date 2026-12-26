package cv.synchat.app;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Person;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

/**
 * Android Foreground Service keeping legitimate active SYNC voice calls alive in background
 * with native ongoing call notifications, mute/return/end actions, audio focus, and immediate
 * ringtone termination on answer/decline/end.
 *
 * Uses NO SYSTEM_ALERT_WINDOW overlay permission.
 */
public class SyncCallForegroundService extends Service {
    public static final String ACTION_START_CALL = "cv.synchat.app.action.START_CALL";
    public static final String ACTION_INCOMING_CALL = "cv.synchat.app.action.INCOMING_CALL";
    public static final String ACTION_UPDATE_CALL = "cv.synchat.app.action.UPDATE_CALL";
    public static final String ACTION_STOP_CALL = "cv.synchat.app.action.STOP_CALL";
    public static final String ACTION_TOGGLE_MUTE = "cv.synchat.app.action.TOGGLE_MUTE";
    public static final String ACTION_ACCEPT_CALL = "cv.synchat.app.action.ACCEPT_CALL";
    public static final String ACTION_DECLINE_CALL = "cv.synchat.app.action.DECLINE_CALL";

    public static final String EXTRA_CALL_ID = "call_id";
    public static final String EXTRA_CALLER_NAME = "caller_name";
    public static final String EXTRA_IS_VIDEO = "is_video";
    public static final String EXTRA_MUTED = "muted";
    public static final String EXTRA_SPEAKING = "speaking";
    public static final String EXTRA_SPEAKER_NAME = "speaker_name";

    private static final int NOTIFICATION_ID_ONGOING = 41001;
    private static final int NOTIFICATION_ID_INCOMING = 41002;
    private static final long MAX_WAKE_LOCK_MS = 4L * 60L * 60L * 1000L; // 4h hard safety cap

    private PowerManager.WakeLock wakeLock;
    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;
    private Ringtone activeRingtone;

    private String currentCallId = "";
    private String currentCallerName = "SYNC Call";
    private boolean currentIsVideo = false;
    private boolean currentMuted = false;
    private boolean currentSpeaking = false;
    private long callStartWallMs = 0L;
    private boolean isIncomingRinging = false;

    @Override
    public void onCreate() {
        super.onCreate();
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || intent.getAction() == null) {
            stopCallCompletely();
            return START_NOT_STICKY;
        }
        String action = intent.getAction();
        switch (action) {
            case ACTION_INCOMING_CALL:
                handleIncomingCall(intent);
                break;
            case ACTION_START_CALL:
                handleStartCall(intent);
                break;
            case ACTION_UPDATE_CALL:
                handleUpdateCall(intent);
                break;
            case ACTION_TOGGLE_MUTE:
                currentMuted = !currentMuted;
                postOngoingNotification();
                SyncNativePlugin.emitCallAction("mute", currentCallId, currentMuted);
                break;
            case ACTION_ACCEPT_CALL:
                stopRingtone();
                isIncomingRinging = false;
                SyncNativePlugin.emitCallAction("accept", currentCallId, false);
                launchAppForCall();
                break;
            case ACTION_DECLINE_CALL:
                String declinedId = currentCallId;
                stopCallCompletely();
                SyncNativePlugin.emitCallAction("decline", declinedId, false);
                break;
            case ACTION_STOP_CALL:
                String endedId = intent.hasExtra(EXTRA_CALL_ID) ? safeStr(intent.getStringExtra(EXTRA_CALL_ID), currentCallId) : currentCallId;
                stopCallCompletely();
                SyncNativePlugin.emitCallAction("end", endedId, false);
                break;
            default:
                break;
        }
        return START_NOT_STICKY;
    }

    private void handleIncomingCall(Intent intent) {
        currentCallId = safeStr(intent.getStringExtra(EXTRA_CALL_ID), "");
        currentCallerName = safeStr(intent.getStringExtra(EXTRA_CALLER_NAME), "Incoming SYNC Call");
        currentIsVideo = intent.getBooleanExtra(EXTRA_IS_VIDEO, false);
        isIncomingRinging = true;

        Notification notification = buildIncomingNotification();
        startCompatForeground(NOTIFICATION_ID_INCOMING, notification, false);
        startRingtone();
    }

    private void handleStartCall(Intent intent) {
        stopRingtone();
        isIncomingRinging = false;
        currentCallId = safeStr(intent.getStringExtra(EXTRA_CALL_ID), currentCallId);
        currentCallerName = safeStr(intent.getStringExtra(EXTRA_CALLER_NAME), currentCallerName);
        currentIsVideo = intent.getBooleanExtra(EXTRA_IS_VIDEO, currentIsVideo);
        currentMuted = intent.getBooleanExtra(EXTRA_MUTED, false);
        currentSpeaking = false;
        if (callStartWallMs == 0L) {
            callStartWallMs = System.currentTimeMillis();
        }
        acquireWakeLock();
        requestVoiceAudioFocus();

        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(NOTIFICATION_ID_INCOMING);
        }
        startCompatForeground(NOTIFICATION_ID_ONGOING, buildOngoingNotification(), true);
    }

    private void handleUpdateCall(Intent intent) {
        if (isIncomingRinging) {
            return;
        }
        if (intent.hasExtra(EXTRA_CALLER_NAME)) {
            currentCallerName = safeStr(intent.getStringExtra(EXTRA_CALLER_NAME), currentCallerName);
        }
        if (intent.hasExtra(EXTRA_MUTED)) {
            currentMuted = intent.getBooleanExtra(EXTRA_MUTED, currentMuted);
        }
        if (intent.hasExtra(EXTRA_SPEAKING)) {
            currentSpeaking = intent.getBooleanExtra(EXTRA_SPEAKING, currentSpeaking);
        }
        postOngoingNotification();
    }

    private void postOngoingNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(NOTIFICATION_ID_ONGOING, buildOngoingNotification());
        }
    }

    private void startCompatForeground(int id, Notification notification, boolean includeMicrophone) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                int type = ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL;
                if (includeMicrophone) {
                    type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
                }
                startForeground(id, notification, type);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(id, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL);
            } else {
                startForeground(id, notification);
            }
        } catch (SecurityException ignored) {
            // Fall back gracefully without microphone type if runtime permission is not yet granted
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(id, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL);
                } else {
                    startForeground(id, notification);
                }
            } catch (Throwable ignored2) {
                stopSelf();
            }
        }
    }

    private Notification buildOngoingNotification() {
        PendingIntent openPi = createActivityIntent("return");
        PendingIntent mutePi = createServiceIntent(ACTION_TOGGLE_MUTE, 102);
        PendingIntent endPi = createServiceIntent(ACTION_STOP_CALL, 103);

        String subtitle = currentMuted
            ? "Muted · Tap to return"
            : (currentSpeaking ? "Speaking · Tap to return" : (currentIsVideo ? "Video call active" : "Voice call active"));

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            Person caller = new Person.Builder().setName(currentCallerName).build();
            Notification.Builder builder = new Notification.Builder(this, MainActivity.CHANNEL_ONGOING_CALL)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(currentCallerName)
                .setContentText(subtitle)
                .setContentIntent(openPi)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setUsesChronometer(true)
                .setWhen(callStartWallMs > 0L ? callStartWallMs : System.currentTimeMillis())
                .setCategory(Notification.CATEGORY_CALL)
                .setStyle(Notification.CallStyle.forOngoingCall(caller, endPi))
                .addAction(new Notification.Action.Builder(
                    null,
                    currentMuted ? "Unmute" : "Mute",
                    mutePi
                ).build())
                .setColor(0xFFFFE600);
            return builder.build();
        }

        return new NotificationCompat.Builder(this, MainActivity.CHANNEL_ONGOING_CALL)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(currentCallerName)
            .setContentText(subtitle)
            .setContentIntent(openPi)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setUsesChronometer(true)
            .setWhen(callStartWallMs > 0L ? callStartWallMs : System.currentTimeMillis())
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .addAction(0, currentMuted ? "Unmute" : "Mute", mutePi)
            .addAction(0, "Return", openPi)
            .addAction(0, "End Call", endPi)
            .setColor(0xFFFFE600)
            .build();
    }

    private Notification buildIncomingNotification() {
        PendingIntent openPi = createActivityIntent("incoming");
        PendingIntent acceptPi = createServiceIntent(ACTION_ACCEPT_CALL, 201);
        PendingIntent declinePi = createServiceIntent(ACTION_DECLINE_CALL, 202);

        String label = currentIsVideo ? "Incoming SYNC video call" : "Incoming SYNC voice call";
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            Person caller = new Person.Builder().setName(currentCallerName).build();
            return new Notification.Builder(this, MainActivity.CHANNEL_CALLS)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(currentCallerName)
                .setContentText(label)
                .setContentIntent(openPi)
                .setFullScreenIntent(openPi, true)
                .setOngoing(true)
                .setCategory(Notification.CATEGORY_CALL)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setStyle(Notification.CallStyle.forIncomingCall(caller, declinePi, acceptPi))
                .setColor(0xFFFFE600)
                .build();
        }

        return new NotificationCompat.Builder(this, MainActivity.CHANNEL_CALLS)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(currentCallerName)
            .setContentText(label)
            .setContentIntent(openPi)
            .setFullScreenIntent(openPi, true)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .addAction(0, "Decline", declinePi)
            .addAction(0, "Accept", acceptPi)
            .setColor(0xFFFFE600)
            .build();
    }

    private PendingIntent createServiceIntent(String action, int reqCode) {
        Intent i = new Intent(this, SyncCallForegroundService.class);
        i.setAction(action);
        i.putExtra(EXTRA_CALL_ID, currentCallId);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getService(this, reqCode, i, flags);
    }

    private PendingIntent createActivityIntent(String mode) {
        Intent i = new Intent(this, MainActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        i.putExtra("sync_call_id", currentCallId);
        i.putExtra("sync_call_mode", mode);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getActivity(this, "incoming".equals(mode) ? 200 : 101, i, flags);
    }

    private void launchAppForCall() {
        Intent i = new Intent(this, MainActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        i.putExtra("sync_call_id", currentCallId);
        i.putExtra("sync_call_mode", "accept");
        startActivity(i);
    }

    private void startRingtone() {
        stopRingtone();
        try {
            if (audioManager != null && audioManager.getRingerMode() != AudioManager.RINGER_MODE_NORMAL) {
                return;
            }
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            activeRingtone = RingtoneManager.getRingtone(getApplicationContext(), uri);
            if (activeRingtone != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    activeRingtone.setAudioAttributes(
                        new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build()
                    );
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    activeRingtone.setLooping(true);
                }
                activeRingtone.play();
            }
        } catch (Throwable ignored) {
            activeRingtone = null;
        }
    }

    private void stopRingtone() {
        if (activeRingtone != null) {
            try {
                if (activeRingtone.isPlaying()) {
                    activeRingtone.stop();
                }
            } catch (Throwable ignored) {
            }
            activeRingtone = null;
        }
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "sync:voice-call");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(MAX_WAKE_LOCK_MS);
            }
        } catch (Throwable ignored) {
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Throwable ignored) {
        }
    }

    private void requestVoiceAudioFocus() {
        if (audioManager == null) {
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
                    .setAudioAttributes(
                        new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build()
                    )
                    .setAcceptsDelayedFocusGain(false)
                    .setOnAudioFocusChangeListener(focusChange -> {
                        // WebRTC manages mic level; avoid killing call on transient focus loss
                    })
                    .build();
                audioManager.requestAudioFocus(focusRequest);
            }
        } catch (Throwable ignored) {
        }
    }

    private void abandonVoiceAudioFocus() {
        if (audioManager == null) {
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusRequest != null) {
                audioManager.abandonAudioFocusRequest(focusRequest);
                focusRequest = null;
            }
        } catch (Throwable ignored) {
        }
    }

    private void stopCallCompletely() {
        stopRingtone();
        isIncomingRinging = false;
        callStartWallMs = 0L;
        currentSpeaking = false;
        currentMuted = false;
        releaseWakeLock();
        abandonVoiceAudioFocus();
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(NOTIFICATION_ID_ONGOING);
            nm.cancel(NOTIFICATION_ID_INCOMING);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        stopSelf();
    }

    @Override
    public void onDestroy() {
        stopRingtone();
        releaseWakeLock();
        abandonVoiceAudioFocus();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private static String safeStr(@Nullable String value, String fallback) {
        return value != null && !value.trim().isEmpty() ? value.trim() : fallback;
    }
}

