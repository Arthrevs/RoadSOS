package in.roadsos.fieldtest;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.GnssStatus;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.Manifest;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.telephony.SmsManager;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import java.util.ArrayList;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/**
 * Foreground service that keeps recording accelerometer and GPS with the
 * screen off. The WebView stops receiving sensor events when the app is not
 * visible, so sensing has to live here. Samples are buffered in memory and
 * handed to the web layer whenever it calls drain(), which then stores and
 * scores them exactly like browser-recorded data.
 */
public class TripService extends Service implements SensorEventListener, LocationListener {

    static final String CHANNEL_ID = "trip-logging";
    static final String ALERT_CHANNEL_ID = "crash-alert";
    static final int NOTIFICATION_ID = 4107;
    static final int ALERT_NOTIFICATION_ID = 4108;
    static final String ACTION_CANCEL_ALERT = "in.roadsos.fieldtest.CANCEL_ALERT";
    // Time to pull the phone out and cancel before contacts are texted.
    static final long ALERT_COUNTDOWN_MS = 30_000;
    // A fix older than this describes where the phone was, not where it is.
    static final long MAX_FIX_AGE_MS = 2_000;
    // A shown speed older than this is history, not the current speed.
    static final long MAX_SHOWN_FIX_AGE_MS = 10_000;
    static final long WATCHDOG_PERIOD_MS = 10_000;
    // Diagnostic events kept between two drains.
    static final int MAX_BUFFERED_EVENTS = 500;
    // SMS result actions, so "sent" means the network accepted it.
    static final String ACTION_SMS_SENT = "in.roadsos.fieldtest.SMS_SENT";
    static final String ACTION_SMS_DELIVERED = "in.roadsos.fieldtest.SMS_DELIVERED";
    // Roughly 14 hours of samples; beyond that the oldest unsent data is dropped
    // rather than letting the app run out of memory.
    static final int MAX_BUFFERED_FLOATS = 4 * 60 * 3600 * 14;

    private static TripService instance;

    private SensorManager sensorManager;
    private LocationManager locationManager;
    private PowerManager.WakeLock wakeLock;

    private final Object lock = new Object();
    private float[] accel = new float[4 * 4096];
    private int accelLen = 0;
    private long chunkStart = 0;
    // The same instant on the monotonic clock; sample offsets are measured from it.
    private long chunkStartMono = 0;
    private final SensorClock sensorClock = new SensorClock();
    private JSONArray events = new JSONArray();
    private GpsWatchdog gpsWatchdog;
    private GnssStatus.Callback gnssCallback;
    private int satellitesUsed = -1;
    private long gnssReportAt = 0;
    private JSONArray gps = new JSONArray();
    private long samples = 0;
    private long droppedFloats = 0;
    private Location lastFix = null;

    // Real alerts: off for field-test trips, so false alarms never text anyone.
    private boolean started = false;
    private boolean alertsOn = false;
    private String[] alertNumbers = new String[0];
    private String riderName = "";
    private final CrashRule rule = new CrashRule();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private Runnable pendingSend = null;
    private JSONObject lastAlert = null;
    // Monotonic stamp of the last fix the rule saw, so duplicates and
    // out-of-order fixes cannot rewind the 2.5 s window.
    private Long lastRuleMt = null;

    // SMS outcome tracking: one callback per contact for sent and delivered.
    private int smsTotal = 0;
    private int smsSentOk = 0;
    private int smsFailed = 0;
    private int smsDelivered = 0;

    static TripService get() {
        return instance;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        IntentFilter filter = new IntentFilter();
        filter.addAction(ACTION_SMS_SENT);
        filter.addAction(ACTION_SMS_DELIVERED);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(smsReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(smsReceiver, filter);
            }
        } catch (Exception ignored) {
            // Without callbacks we still send, but we never claim success.
        }
    }

    /**
     * Turns Android's per-message callbacks into an honest alert state. Until
     * the network answers, the state is "queued" and the UI says so.
     */
    private final BroadcastReceiver smsReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            String action = intent == null ? null : intent.getAction();
            boolean ok = getResultCode() == Activity.RESULT_OK;
            if (ACTION_SMS_SENT.equals(action)) {
                if (ok) smsSentOk++;
                else smsFailed++;
                reportSmsProgress();
            } else if (ACTION_SMS_DELIVERED.equals(action)) {
                if (ok) smsDelivered++;
                reportSmsProgress();
            }
        }
    };

    private void reportSmsProgress() {
        if (smsSentOk + smsFailed < smsTotal) {
            setAlertState("queued", smsSentOk);
            return;
        }
        if (smsSentOk == 0) {
            setAlertState("failed", 0);
            updateAlertNotification("Could not send emergency SMS", "Call 112 now if you need help.");
            return;
        }
        setAlertState(smsDelivered > 0 ? "delivered" : "sent", smsSentOk);
        updateAlertNotification(
            smsDelivered > 0 ? "Emergency SMS delivered" : "Emergency SMS accepted by the network",
            smsFailed > 0
                ? smsFailed + " message part(s) did not go through. Check the phone."
                : "Your contacts are being reached.");
    }

    @Override
    @SuppressLint("MissingPermission")
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_CANCEL_ALERT.equals(intent.getAction())) {
            cancelAlert();
            return START_STICKY;
        }
        if (intent != null && intent.hasExtra("alerts")) {
            alertsOn = intent.getBooleanExtra("alerts", false);
            String[] numbers = intent.getStringArrayExtra("numbers");
            alertNumbers = numbers != null ? numbers : new String[0];
            String name = intent.getStringExtra("name");
            riderName = name != null ? name : "";
        }
        startInForeground();
        if (started) return START_STICKY;
        started = true;

        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "roadsos:trip");
        wakeLock.acquire();

        synchronized (lock) {
            chunkStart = System.currentTimeMillis();
            chunkStartMono = SystemClock.elapsedRealtime();
        }
        noteEvent("service_start", powerState(pm));
        watchPowerState();

        sensorManager = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        Sensor accelerometer = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        if (accelerometer != null) {
            // ~60 Hz, close to what Chrome delivers to devicemotion.
            sensorManager.registerListener(this, accelerometer, 16_667);
        }

        locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        requestGps();
        watchSatellites();
        gpsWatchdog = new GpsWatchdog(SystemClock.elapsedRealtime());
        handler.postDelayed(gpsCheck, WATCHDOG_PERIOD_MS);
        return START_STICKY;
    }

    @SuppressLint("MissingPermission")
    private void requestGps() {
        try {
            locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, this, Looper.getMainLooper());
        } catch (SecurityException | IllegalArgumentException e) {
            // Without GPS the trip still records motion; the log says why.
            noteEvent("gps_request_failed", e.getClass().getSimpleName() + ": " + e.getMessage());
        }
    }

    // ─── Why GPS went quiet ─────────────────────────────────────────────────
    // A field trip lost GPS after three minutes while motion kept recording,
    // and the log could not say why. These events answer that next time.

    private final Runnable gpsCheck = new Runnable() {
        @Override
        public void run() {
            long now = SystemClock.elapsedRealtime();
            if (gpsWatchdog.shouldRestart(now)) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                String satellites = satellitesUsed < 0
                    ? "no satellite report"
                    : satellitesUsed + " satellites used " + (now - gnssReportAt) / 1000 + " s ago";
                noteEvent("gps_restart", "silent " + gpsWatchdog.silentFor(now) / 1000 + " s, "
                    + satellites + ", " + powerState(pm));
                locationManager.removeUpdates(TripService.this);
                requestGps();
            }
            handler.postDelayed(this, WATCHDOG_PERIOD_MS);
        }
    };

    private String powerState(PowerManager pm) {
        StringBuilder s = new StringBuilder();
        s.append("screen ").append(pm.isInteractive() ? "on" : "off");
        s.append(", battery saver ").append(pm.isPowerSaveMode() ? "on" : "off");
        // 1 or 2 here means the system switches GPS off with the screen.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            s.append(", location power mode ").append(pm.getLocationPowerSaveMode());
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            s.append(", battery optimisation ")
                .append(pm.isIgnoringBatteryOptimizations(getPackageName()) ? "exempt" : "applies");
        }
        return s.toString();
    }

    private final BroadcastReceiver powerReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            String action = intent == null || intent.getAction() == null ? "" : intent.getAction();
            noteEvent(action.substring(action.lastIndexOf('.') + 1).toLowerCase(java.util.Locale.ROOT), powerState(pm));
        }
    };

    private void watchPowerState() {
        IntentFilter filter = new IntentFilter();
        filter.addAction(Intent.ACTION_SCREEN_ON);
        filter.addAction(Intent.ACTION_SCREEN_OFF);
        filter.addAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED);
        // System broadcasts only, so no export flag is needed.
        ContextCompat.registerReceiver(this, powerReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @SuppressLint("MissingPermission")
    private void watchSatellites() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return;
        gnssCallback = new GnssStatus.Callback() {
            @Override
            public void onSatelliteStatusChanged(GnssStatus status) {
                int used = 0;
                for (int i = 0; i < status.getSatelliteCount(); i++) {
                    if (status.usedInFix(i)) used++;
                }
                satellitesUsed = used;
                gnssReportAt = SystemClock.elapsedRealtime();
            }
        };
        try {
            locationManager.registerGnssStatusCallback(gnssCallback, handler);
        } catch (SecurityException e) {
            noteEvent("gnss_status_unavailable", e.getMessage());
        }
    }

    private void noteEvent(String type, String detail) {
        try {
            JSONObject e = new JSONObject();
            e.put("t", System.currentTimeMillis());
            e.put("type", type);
            e.put("detail", detail);
            synchronized (lock) {
                if (events.length() < MAX_BUFFERED_EVENTS) events.put(e);
            }
        } catch (Exception ignored) {
            // Diagnostics must never stop a trip.
        }
    }

    private void startInForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Trip logging", NotificationManager.IMPORTANCE_LOW);
            nm.createNotificationChannel(channel);
        }
        Intent open = new Intent(this, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(alertsOn ? "RoadSOS is watching this trip" : "RoadSOS is logging this trip")
            .setContentText(alertsOn
                ? "Real alerts on: a sudden stop texts your contacts unless you cancel."
                : "Record only. No alerts are sent.")
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setContentIntent(pi)
            .build();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        // When the reading was taken, not when it was delivered: readings that
        // arrive together must not share a time.
        long mono = sensorClock.toElapsedMs(event.timestamp, SystemClock.elapsedRealtimeNanos());
        synchronized (lock) {
            if (accelLen + 4 > accel.length) {
                if (accel.length >= MAX_BUFFERED_FLOATS) {
                    // Drop the oldest half; record how much was lost.
                    int half = accelLen / 2 - (accelLen / 2) % 4;
                    System.arraycopy(accel, half, accel, 0, accelLen - half);
                    accelLen -= half;
                    droppedFloats += half;
                } else {
                    float[] bigger = new float[Math.min(accel.length * 2, MAX_BUFFERED_FLOATS)];
                    System.arraycopy(accel, 0, bigger, 0, accelLen);
                    accel = bigger;
                }
            }
            accel[accelLen++] = (float) (mono - chunkStartMono);
            accel[accelLen++] = event.values[0];
            accel[accelLen++] = event.values[1];
            accel[accelLen++] = event.values[2];
            samples++;
        }
        CrashRule.Hit hit = rule.onAccel(CrashRule.gForce(event.values[0], event.values[1], event.values[2]), mono);
        // A Hit can also be a hard-braking candidate, which must never alert.
        if (hit != null && hit.alert) onCrash(hit);
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {}

    @Override
    public void onLocationChanged(Location location) {
        if (location == null) return;
        // Monotonic stamp: immune to the wall clock being corrected mid-trip.
        long mono = location.getElapsedRealtimeNanos() / 1_000_000L;
        if (gpsWatchdog != null) {
            long lost = gpsWatchdog.onFix(SystemClock.elapsedRealtime());
            if (lost > 0) noteEvent("gps_recovered", "after " + lost / 1000 + " s");
        }
        try {
            JSONObject fix = new JSONObject();
            fix.put("t", location.getTime());
            fix.put("mt", mono);
            fix.put("rx", System.currentTimeMillis());
            fix.put("rxm", SystemClock.elapsedRealtime());
            fix.put("lat", location.getLatitude());
            fix.put("lon", location.getLongitude());
            fix.put("speed", location.hasSpeed() ? location.getSpeed() : JSONObject.NULL);
            fix.put("accuracy", location.hasAccuracy() ? location.getAccuracy() : JSONObject.NULL);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && location.hasSpeedAccuracy()) {
                fix.put("speedAccuracy", location.getSpeedAccuracyMetersPerSecond());
            }
            synchronized (lock) {
                gps.put(fix);
                lastFix = location;
            }
        } catch (Exception ignored) {
            // A malformed fix is skipped rather than stopping the trip.
        }

        // The rule only sees fixes good enough to describe motion.
        if (!location.hasSpeed()) return;
        if (!CrashRule.usableFix(location.hasAccuracy(), location.getAccuracy())) return;
        long age = SystemClock.elapsedRealtime() - mono;
        if (age > MAX_FIX_AGE_MS) return; // stale or cached fix
        if (lastRuleMt != null && mono <= lastRuleMt) return; // duplicate / out of order
        lastRuleMt = mono;

        CrashRule.Hit hit = rule.onGps(location.getSpeed() * 3.6, mono, SystemClock.elapsedRealtime());
        if (hit != null && hit.alert) onCrash(hit);
    }

    @Override
    public void onStatusChanged(String provider, int status, Bundle extras) {}

    @Override
    public void onProviderEnabled(String provider) {
        noteEvent("provider_enabled", provider);
    }

    @Override
    public void onProviderDisabled(String provider) {
        noteEvent("provider_disabled", provider);
    }

    /** Everything recorded since the last call, in the web layer's chunk shape. */
    JSONObject drain() throws Exception {
        synchronized (lock) {
            ByteBuffer bytes = ByteBuffer.allocate(accelLen * 4).order(ByteOrder.LITTLE_ENDIAN);
            for (int i = 0; i < accelLen; i++) bytes.putFloat(accel[i]);
            JSONObject out = new JSONObject();
            out.put("t0", chunkStart);
            out.put("mt0", chunkStartMono);
            out.put("events", events);
            out.put("accel", android.util.Base64.encodeToString(bytes.array(), android.util.Base64.NO_WRAP));
            out.put("gps", gps);
            out.put("samples", samples);
            out.put("droppedSamples", droppedFloats / 4);
            accelLen = 0;
            gps = new JSONArray();
            events = new JSONArray();
            chunkStart = System.currentTimeMillis();
            chunkStartMono = SystemClock.elapsedRealtime();
            return out;
        }
    }

    // ─── Real crash alerts ──────────────────────────────────────────────────

    private void onCrash(CrashRule.Hit hit) {
        if (!alertsOn || pendingSend != null) return;
        try {
            lastAlert = new JSONObject();
            lastAlert.put("t", hit.t);
            lastAlert.put("trigger", hit.trigger);
            lastAlert.put("state", "counting_down");
        } catch (Exception ignored) {
            // Status reporting is best effort.
        }
        showAlertNotification();
        pendingSend = this::sendAlertSms;
        handler.postDelayed(pendingSend, ALERT_COUNTDOWN_MS);
    }

    private void showAlertNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(ALERT_CHANNEL_ID, "Crash alert", NotificationManager.IMPORTANCE_HIGH);
            channel.enableVibration(true);
            channel.setVibrationPattern(new long[] {0, 800, 400, 800, 400, 800});
            channel.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM),
                new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build());
            channel.setBypassDnd(true);
            nm.createNotificationChannel(channel);
        }
        Intent cancel = new Intent(this, TripService.class).setAction(ACTION_CANCEL_ALERT);
        PendingIntent cancelPi = PendingIntent.getService(this, 1, cancel, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent openPi = PendingIntent.getActivity(this, 2, open, PendingIntent.FLAG_IMMUTABLE);
        Notification n = new NotificationCompat.Builder(this, ALERT_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_warning)
            .setContentTitle("Possible crash detected")
            .setContentText("Texting your emergency contacts in 30 s. Tap I'm OK to cancel.")
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setOngoing(true)
            .setUsesChronometer(true)
            .setChronometerCountDown(true)
            .setWhen(System.currentTimeMillis() + ALERT_COUNTDOWN_MS)
            .setFullScreenIntent(openPi, true)
            .setContentIntent(openPi)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "I'm OK, cancel", cancelPi)
            .build();
        n.flags |= Notification.FLAG_INSISTENT;
        nm.notify(ALERT_NOTIFICATION_ID, n);
    }

    private void cancelAlert() {
        if (pendingSend == null) return;
        handler.removeCallbacks(pendingSend);
        pendingSend = null;
        setAlertState("cancelled", 0);
        updateAlertNotification("Alert cancelled", "No one was texted.");
    }

    private void sendAlertSms() {
        pendingSend = null;
        Double lat = null;
        Double lon = null;
        Float acc = null;
        synchronized (lock) {
            if (lastFix != null) {
                lat = lastFix.getLatitude();
                lon = lastFix.getLongitude();
                acc = lastFix.hasAccuracy() ? lastFix.getAccuracy() : null;
            }
        }
        boolean allowed = ContextCompat.checkSelfPermission(this, Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED;
        if (!allowed || alertNumbers.length == 0) {
            setAlertState("failed", 0);
            updateAlertNotification("Could not send emergency SMS", "Call 112 now if you need help.");
            return;
        }

        String body = CrashAlertMessage.build(riderName, lat, lon, acc, System.currentTimeMillis());
        SmsManager sms = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
            ? getSystemService(SmsManager.class)
            : SmsManager.getDefault();
        if (sms == null) {
            setAlertState("failed", 0);
            updateAlertNotification("Could not send emergency SMS", "Call 112 now if you need help.");
            return;
        }

        ArrayList<String> parts = sms.divideMessage(body);
        // One callback per message part per contact.
        smsTotal = alertNumbers.length * parts.size();
        smsSentOk = 0;
        smsFailed = 0;
        smsDelivered = 0;
        setAlertState("queued", 0);

        int code = 100;
        for (String number : alertNumbers) {
            ArrayList<PendingIntent> sentIntents = new ArrayList<>();
            ArrayList<PendingIntent> deliveryIntents = new ArrayList<>();
            for (int i = 0; i < parts.size(); i++) {
                sentIntents.add(smsPending(ACTION_SMS_SENT, code++, number));
                deliveryIntents.add(smsPending(ACTION_SMS_DELIVERED, code++, number));
            }
            try {
                sms.sendMultipartTextMessage(number, null, parts, sentIntents, deliveryIntents);
            } catch (Exception e) {
                smsFailed += parts.size();
            }
        }

        // Never claim success here: the receiver decides "sent" or "delivered".
        if (smsFailed >= smsTotal) {
            setAlertState("failed", 0);
            updateAlertNotification("Could not send emergency SMS", "Call 112 now if you need help.");
        } else {
            updateAlertNotification(
                "Emergency SMS queued",
                "Sending to " + alertNumbers.length + " contact(s). This screen updates when the network confirms.");
        }
    }

    private PendingIntent smsPending(String action, int code, String number) {
        Intent intent = new Intent(action).setPackage(getPackageName());
        intent.putExtra("number", number);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(this, code, intent, flags);
    }

    private void setAlertState(String state, int sent) {
        try {
            if (lastAlert == null) lastAlert = new JSONObject();
            lastAlert.put("state", state);
            lastAlert.put("sent", sent);
        } catch (Exception ignored) {
            // Status reporting is best effort.
        }
    }

    private void updateAlertNotification(String title, String text) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        Notification n = new NotificationCompat.Builder(this, ALERT_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_warning)
            .setContentTitle(title)
            .setContentText(text)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .build();
        nm.notify(ALERT_NOTIFICATION_ID, n);
    }

    JSONObject status() throws Exception {
        synchronized (lock) {
            JSONObject out = new JSONObject();
            out.put("running", true);
            out.put("alerts", alertsOn);
            if (lastAlert != null) out.put("lastAlert", new JSONObject(lastAlert.toString()));
            out.put("samples", samples);
            out.put("buffered", accelLen / 4);
            if (lastFix != null) {
                long age = SystemClock.elapsedRealtime() - lastFix.getElapsedRealtimeNanos() / 1_000_000L;
                boolean shown = lastFix.hasSpeed() && age <= MAX_SHOWN_FIX_AGE_MS
                    && CrashRule.usableFix(lastFix.hasAccuracy(), lastFix.getAccuracy());
                out.put("speed", shown ? lastFix.getSpeed() : JSONObject.NULL);
                out.put("accuracy", lastFix.hasAccuracy() ? lastFix.getAccuracy() : JSONObject.NULL);
            }
            return out;
        }
    }

    @Override
    public void onDestroy() {
        if (pendingSend != null) handler.removeCallbacks(pendingSend);
        if (sensorManager != null) sensorManager.unregisterListener(this);
        handler.removeCallbacks(gpsCheck);
        if (locationManager != null) locationManager.removeUpdates(this);
        if (gnssCallback != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            locationManager.unregisterGnssStatusCallback(gnssCallback);
        }
        try {
            unregisterReceiver(powerReceiver);
        } catch (Exception ignored) {
            // Not registered; nothing to undo.
        }
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        try {
            unregisterReceiver(smsReceiver);
        } catch (Exception ignored) {
            // Not registered; nothing to undo.
        }
        instance = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
