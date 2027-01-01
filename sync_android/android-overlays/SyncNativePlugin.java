package cv.synchat.app;

import android.app.Activity;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.view.Display;
import android.view.HapticFeedbackConstants;
import android.view.View;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.ads.AdError;
import com.google.android.gms.ads.AdRequest;
import com.google.android.gms.ads.FullScreenContentCallback;
import com.google.android.gms.ads.LoadAdError;
import com.google.android.gms.ads.rewarded.RewardedAd;
import com.google.android.gms.ads.rewarded.RewardedAdLoadCallback;
import com.google.android.gms.ads.rewarded.ServerSideVerificationOptions;
import java.lang.ref.WeakReference;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Capacitor 7 bridge exposing SYNC Android native capabilities:
 * - Call lifecycle foreground service: onCallStart, onIncomingCall, onSpeakingChange,
 *   onCallMute, onCallDurationUpdate, onCallEnd
 * - Hardware display refresh-rate introspection (never fabricated)
 * - Native haptic feedback
 * - Deduplicated native notifications
 */
@CapacitorPlugin(name = "SyncNative")
public class SyncNativePlugin extends Plugin {
    private static WeakReference<SyncNativePlugin> activeInstance = new WeakReference<>(null);
    private static final int MAX_DEDUPE = 200;
    private final Map<String, Long> recentNotificationIds = new LinkedHashMap<String, Long>(32, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, Long> eldest) {
            return size() > MAX_DEDUPE;
        }
    };

    private String lastActiveCallId = "";

    @Override
    public void load() {
        super.load();
        activeInstance = new WeakReference<>(this);
    }

    @Override
    protected void handleOnDestroy() {
        SyncNativePlugin current = activeInstance.get();
        if (current == this) {
            activeInstance.clear();
        }
        super.handleOnDestroy();
    }

    public static void emitCallAction(String action, String callId, boolean muted) {
        SyncNativePlugin plugin = activeInstance.get();
        if (plugin == null) {
            return;
        }
        JSObject data = new JSObject();
        data.put("action", action);
        data.put("callId", callId != null ? callId : "");
        data.put("muted", muted);
        plugin.notifyListeners("callAction", data, true);
    }

    public static void emitBackPressed() {
        SyncNativePlugin plugin = activeInstance.get();
        if (plugin == null) {
            return;
        }
        plugin.notifyListeners("backPressed", new JSObject());
    }

    @PluginMethod
    public void onCallStart(PluginCall call) {
        String callId = call.getString("callId", "");
        String callerName = call.getString("callerName", "SYNC Call");
        boolean isVideo = Boolean.TRUE.equals(call.getBoolean("isVideo", false));
        boolean muted = Boolean.TRUE.equals(call.getBoolean("muted", false));

        if (!callId.isEmpty() && callId.equals(lastActiveCallId)) {
            call.resolve();
            return;
        }
        lastActiveCallId = callId;

        Intent i = new Intent(getContext(), SyncCallForegroundService.class);
        i.setAction(SyncCallForegroundService.ACTION_START_CALL);
        i.putExtra(SyncCallForegroundService.EXTRA_CALL_ID, callId);
        i.putExtra(SyncCallForegroundService.EXTRA_CALLER_NAME, callerName);
        i.putExtra(SyncCallForegroundService.EXTRA_IS_VIDEO, isVideo);
        i.putExtra(SyncCallForegroundService.EXTRA_MUTED, muted);
        ContextCompat.startForegroundService(getContext(), i);
        call.resolve();
    }

    @PluginMethod
    public void onIncomingCall(PluginCall call) {
        String callId = call.getString("callId", "");
        String callerName = call.getString("callerName", "Incoming SYNC Call");
        boolean isVideo = Boolean.TRUE.equals(call.getBoolean("isVideo", false));

        Intent i = new Intent(getContext(), SyncCallForegroundService.class);
        i.setAction(SyncCallForegroundService.ACTION_INCOMING_CALL);
        i.putExtra(SyncCallForegroundService.EXTRA_CALL_ID, callId);
        i.putExtra(SyncCallForegroundService.EXTRA_CALLER_NAME, callerName);
        i.putExtra(SyncCallForegroundService.EXTRA_IS_VIDEO, isVideo);
        ContextCompat.startForegroundService(getContext(), i);
        call.resolve();
    }

    @PluginMethod
    public void onSpeakingChange(PluginCall call) {
        boolean speaking = Boolean.TRUE.equals(call.getBoolean("speaking", false));
        String speakerName = call.getString("speakerName", null);

        Intent i = new Intent(getContext(), SyncCallForegroundService.class);
        i.setAction(SyncCallForegroundService.ACTION_UPDATE_CALL);
        i.putExtra(SyncCallForegroundService.EXTRA_SPEAKING, speaking);
        if (speakerName != null && !speakerName.trim().isEmpty()) {
            i.putExtra(SyncCallForegroundService.EXTRA_CALLER_NAME, speakerName.trim());
        }
        getContext().startService(i);
        call.resolve();
    }

    @PluginMethod
    public void onCallMute(PluginCall call) {
        boolean muted = Boolean.TRUE.equals(call.getBoolean("muted", false));

        Intent i = new Intent(getContext(), SyncCallForegroundService.class);
        i.setAction(SyncCallForegroundService.ACTION_UPDATE_CALL);
        i.putExtra(SyncCallForegroundService.EXTRA_MUTED, muted);
        getContext().startService(i);
        call.resolve();
    }

    @PluginMethod
    public void onCallDurationUpdate(PluginCall call) {
        // Ongoing notification uses native chronometer (zero wakeups per second!).
        // Kept as a validated API method for web-layer parity.
        call.resolve();
    }

    @PluginMethod
    public void onCallEnd(PluginCall call) {
        String callId = call.getString("callId", lastActiveCallId);
        lastActiveCallId = "";

        Intent i = new Intent(getContext(), SyncCallForegroundService.class);
        i.setAction(SyncCallForegroundService.ACTION_STOP_CALL);
        i.putExtra(SyncCallForegroundService.EXTRA_CALL_ID, callId);
        getContext().startService(i);
        call.resolve();
    }

    @PluginMethod
    public void getDisplayInfo(PluginCall call) {
        Activity activity = getActivity();
        JSObject result = new JSObject();
        result.put("sdkInt", Build.VERSION.SDK_INT);
        JSArray supported = new JSArray();
        float activeRate = 60f;
        int width = 0;
        int height = 0;

        if (activity != null) {
            Display display = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                ? activity.getDisplay()
                : activity.getWindowManager().getDefaultDisplay();
            if (display != null) {
                activeRate = display.getRefreshRate();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    Display.Mode current = display.getMode();
                    width = current.getPhysicalWidth();
                    height = current.getPhysicalHeight();
                    for (Display.Mode mode : display.getSupportedModes()) {
                        if (mode.getPhysicalWidth() == width && mode.getPhysicalHeight() == height) {
                            try {
                                supported.put((double) Math.round(mode.getRefreshRate() * 100f) / 100d);
                            } catch (org.json.JSONException ignored) {
                                // Ignore non-finite display mode rate
                            }
                        }
                    }
                }
            }
        }
        result.put("refreshRate", Math.round(activeRate * 100f) / 100f);
        result.put("supportedRefreshRates", supported);
        result.put("width", width);
        result.put("height", height);
        call.resolve(result);
    }

    @PluginMethod
    public void hapticImpact(PluginCall call) {
        String style = call.getString("style", "light");
        Activity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(() -> {
                View decor = activity.getWindow() != null ? activity.getWindow().getDecorView() : null;
                if (decor != null) {
                    int feedback = HapticFeedbackConstants.CLOCK_TICK;
                    if ("heavy".equals(style)) {
                        feedback = HapticFeedbackConstants.LONG_PRESS;
                    } else if ("medium".equals(style)) {
                        feedback = HapticFeedbackConstants.VIRTUAL_KEY;
                    }
                    decor.performHapticFeedback(feedback);
                    return;
                }
                Vibrator v = (Vibrator) getContext().getSystemService(Context.VIBRATOR_SERVICE);
                if (v != null && v.hasVibrator()) {
                    long ms = "heavy".equals(style) ? 28L : ("medium".equals(style) ? 16L : 10L);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
                    } else {
                        v.vibrate(ms);
                    }
                }
            });
        }
        call.resolve();
    }

    @PluginMethod
    public void showNativeNotification(PluginCall call) {
        String id = call.getString("id", "");
        String title = call.getString("title", "SYNC");
        String body = call.getString("body", "");
        String channelId = call.getString("channelId", MainActivity.CHANNEL_MESSAGES);
        String routePath = call.getString("path", "/channels/@me");

        long now = System.currentTimeMillis();
        if (!id.isEmpty()) {
            synchronized (recentNotificationIds) {
                Long prev = recentNotificationIds.get(id);
                if (prev != null && (now - prev) < 10_000L) {
                    call.resolve();
                    return;
                }
                recentNotificationIds.put(id, now);
            }
        }

        NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) {
            call.resolve();
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            && nm.getCurrentInterruptionFilter() == NotificationManager.INTERRUPTION_FILTER_NONE) {
            call.resolve();
            return;
        }

        Intent openIntent = new Intent(getContext(), MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        openIntent.putExtra("sync_route_path", routePath);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pi = PendingIntent.getActivity(getContext(), Math.abs(id.hashCode()), openIntent, flags);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(getContext(), channelId)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .setColor(0xFFFFE600)
            .setPriority(MainActivity.CHANNEL_MENTIONS.equals(channelId)
                ? NotificationCompat.PRIORITY_HIGH
                : NotificationCompat.PRIORITY_DEFAULT);

        nm.notify(id.isEmpty() ? (int) (now & 0x7fffffff) : Math.abs(id.hashCode()), builder.build());
        call.resolve();
    }

    @PluginMethod
    public void showRewardedAd(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing()) {
            JSObject fail = new JSObject();
            fail.put("completed", false);
            fail.put("error", "Activity is not ready to display an advertisement.");
            call.resolve(fail);
            return;
        }

        final String sessionId = call.getString("sessionId", "");
        final String userId = call.getString("userId", "");
        final String defaultUnitId = "ca-app-pub-5963967211552941/4220703490";
        String requestedUnit = call.getString("adUnitId", defaultUnitId);
        final String adUnitId = (requestedUnit != null && !requestedUnit.trim().isEmpty())
            ? requestedUnit.trim()
            : defaultUnitId;

        if (sessionId.isEmpty() || userId.isEmpty()) {
            JSObject fail = new JSObject();
            fail.put("completed", false);
            fail.put("error", "Missing verified reward session information.");
            call.resolve(fail);
            return;
        }

        final AtomicBoolean resolved = new AtomicBoolean(false);
        final AtomicBoolean earned = new AtomicBoolean(false);

        activity.runOnUiThread(() -> {
            AdRequest adRequest = new AdRequest.Builder().build();
            RewardedAd.load(
                activity,
                adUnitId,
                adRequest,
                new RewardedAdLoadCallback() {
                    @Override
                    public void onAdFailedToLoad(LoadAdError loadAdError) {
                        if (resolved.compareAndSet(false, true)) {
                            JSObject res = new JSObject();
                            res.put("completed", false);
                            res.put("error", "No advertisements are available right now. Please try again later.");
                            call.resolve(res);
                        }
                    }

                    @Override
                    public void onAdLoaded(RewardedAd rewardedAd) {
                        ServerSideVerificationOptions ssv = new ServerSideVerificationOptions.Builder()
                            .setUserId(userId)
                            .setCustomData(sessionId)
                            .build();
                        rewardedAd.setServerSideVerificationOptions(ssv);
                        rewardedAd.setFullScreenContentCallback(new FullScreenContentCallback() {
                            @Override
                            public void onAdDismissedFullScreenContent() {
                                if (resolved.compareAndSet(false, true)) {
                                    JSObject res = new JSObject();
                                    if (earned.get()) {
                                        res.put("completed", true);
                                    } else {
                                        res.put("completed", false);
                                        res.put("cancelled", true);
                                    }
                                    call.resolve(res);
                                }
                            }

                            @Override
                            public void onAdFailedToShowFullScreenContent(AdError adError) {
                                if (resolved.compareAndSet(false, true)) {
                                    JSObject res = new JSObject();
                                    res.put("completed", false);
                                    res.put("error", "Unable to show advertisement right now. Please try again.");
                                    call.resolve(res);
                                }
                            }
                        });

                        rewardedAd.show(activity, rewardItem -> {
                            // Never credit client-side: AdMob SSV callback credits Uranium on the backend.
                            earned.set(true);
                        });
                    }
                }
            );
        });
    }
}

