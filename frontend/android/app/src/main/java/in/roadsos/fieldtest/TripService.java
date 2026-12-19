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
    private final TripGps gpsHealth = new TripGps();
    private boolean motionRegistered;
    private boolean lastLimited;
    private boolean restored;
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
    }

    void reportSmsProgress() {
        String state=SmsReceipt.trip.overall();
        setAlertState(state,0);
        String title="Emergency SMS: "+state;
        String text="Check trip details. Receipt does not mean someone has read the alert.";
        if ("failed".equals(state)) text="SMS failed. Use another way to call for help.";
        if ("sent".equals(state)) text="Sent. Delivery is unconfirmed.";
        if ("partial".equals(state)) text="Some parts or contacts are still unconfirmed or failed.";
        updateAlertNotification(title,text);
    }

    @Override
    @SuppressLint("MissingPermission")
    public int onStartCommand(Intent intent, int flags, int startId) {
        boolean cancelling = intent != null && ACTION_CANCEL_ALERT.equals(intent.getAction());
        if (started) {
            if (cancelling) cancelAlert();
            return START_STICKY;
        }
        restored = intent == null || cancelling;
        try {
            ActiveTrip trip = ActiveTrip.load(this);
            alertsOn = trip.alerts;
            alertNumbers = trip.numbers;
            riderName = trip.name;
            startInForeground();
        } catch (Exception error) {
            // Never guess the user's opt-in or start a silent record-only trip.
            ActiveTrip.clear(this);
            warnStopped();
            stopSelf();
            return START_NOT_STICKY;
        }
        started = true;

        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "roadsos:trip");
        wakeLock.acquire();

        synchronized (lock) {
            chunkStart = System.currentTimeMillis();
        }

        sensorManager = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        Sensor accelerometer = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        if (accelerometer != null) {
            // ~60 Hz, close to what Chrome delivers to devicemotion.
            motionRegistered = sensorManager.registerListener(this, accelerometer, 16_667);
        }

        locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        gpsHealth.start(SystemClock.elapsedRealtime());
        subscribeGps();
        handler.postDelayed(gpsWatch, TripGps.STALL_MS);
        refreshProtection();
        handler.postDelayed(protectionWatch, 5000);
        if (cancelling) updateAlertNotification("Alert interrupted", "Check your messages before relying on an alert.");
        return START_STICKY;
    }

    private void warnStopped() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL_ID, "Trip logging", NotificationManager.IMPORTANCE_DEFAULT));
        }
        nm.notify(NOTIFICATION_ID + 2, new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_warning)
            .setContentTitle("Trip protection stopped")
            .setContentText("Open RoadSOS and resume the trip. Alerts are not active.").build());
    }

    @SuppressLint("MissingPermission")
    private void subscribeGps() {
        try {
            locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, this, Looper.getMainLooper());
        } catch (SecurityException | IllegalArgumentException ignored) {
            // Keep recording motion. The watchdog retries without triggering a directory request.
        }
    }

    private void unsubscribeGps() {
        if (locationManager == null) return;
        try { locationManager.removeUpdates(this); } catch (SecurityException ignored) {}
    }

    private final Runnable gpsWatch = new Runnable() {
        @Override public void run() {
            if (!started) return;
            long now = SystemClock.elapsedRealtime();
            if (gpsHealth.retryDue(now)) {
                unsubscribeGps();
                subscribeGps();
                refreshProtection();
            }
            handler.postDelayed(this, gpsHealth.delay(now));
        }
    };

    private boolean limited() {
        return !motionRegistered || !gpsHealth.usable(SystemClock.elapsedRealtime())
            || ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED
            || (alertsOn && (alertNumbers.length == 0
            || ContextCompat.checkSelfPermission(this, Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED
            || !androidx.core.app.NotificationManagerCompat.from(this).areNotificationsEnabled()));
    }

    private final Runnable protectionWatch = new Runnable() {
        @Override public void run() {
            if (!started) return;
            refreshProtection();
            handler.postDelayed(this, 5000);
        }
    };

    private void refreshProtection() {
        boolean limited = limited();
        if (limited == lastLimited) return;
        lastLimited = limited;
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(NOTIFICATION_ID, tripNotification());
    }

    private Notification tripNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Trip logging", NotificationManager.IMPORTANCE_LOW);
            nm.createNotificationChannel(channel);
        }
        Intent open = new Intent(this, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setOnlyAlertOnce(true)
            .setContentTitle(alertsOn && lastLimited ? "Trip protection limited" : alertsOn ? "RoadSOS is watching this trip" : "RoadSOS is logging this trip")
            .setContentText(alertsOn && lastLimited ? "Check GPS, motion and permissions. Alerts may be unavailable." : alertsOn
                ? "Possible crash alerts enabled. Cancel within 30 seconds to prevent SMS."
                : "Record only. No alerts are sent.")
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setContentIntent(pi)
            .build();
    }

    private void startInForeground() {
        lastLimited = true;
        Notification notification = tripNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        long now = System.currentTimeMillis();
        // The rule compares against GPS arrival times, so both sides must use
        // the same monotonic clock. Wall clock is kept only for the log.
        long mono = SystemClock.elapsedRealtime();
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
            accel[accelLen++] = (float) (now - chunkStart);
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
        long received = SystemClock.elapsedRealtime();
        boolean usable = gpsHealth.accept(mono, received,
            location.hasAccuracy() ? location.getAccuracy() : Float.NaN,
            location.hasSpeed() ? location.getSpeed() : Float.NaN);
        if (usable && lastLimited) refreshProtection();
        try {
            JSONObject fix = new JSONObject();
            fix.put("t", location.getTime());
            fix.put("mt", mono);
            fix.put("ruleEligible", usable);
            fix.put("rx", System.currentTimeMillis());
            fix.put("lat", location.getLatitude());
            fix.put("lon", location.getLongitude());
            fix.put("speed", location.hasSpeed() ? location.getSpeed() : JSONObject.NULL);
            fix.put("accuracy", location.hasAccuracy() ? location.getAccuracy() : JSONObject.NULL);
            synchronized (lock) {
                gps.put(fix);
                lastFix = location;
            }
        } catch (Exception ignored) {
            // A malformed fix is skipped rather than stopping the trip.
        }

        if (!usable) return;
        CrashRule.Hit hit = rule.onGps(location.getSpeed() * 3.6, mono, received);
        if (hit != null && hit.alert) onCrash(hit);
    }

    @Override
    public void onStatusChanged(String provider, int status, Bundle extras) {}

    @Override
    public void onProviderEnabled(String provider) {}

    @Override
    public void onProviderDisabled(String provider) {}

    /** Everything recorded since the last call, in the web layer's chunk shape. */
    JSONObject drain() throws Exception {
        synchronized (lock) {
            ByteBuffer bytes = ByteBuffer.allocate(accelLen * 4).order(ByteOrder.LITTLE_ENDIAN);
            for (int i = 0; i < accelLen; i++) bytes.putFloat(accel[i]);
            JSONObject out = new JSONObject();
            out.put("t0", chunkStart);
            out.put("accel", android.util.Base64.encodeToString(bytes.array(), android.util.Base64.NO_WRAP));
            out.put("gps", gps);
            out.put("samples", samples);
            out.put("droppedSamples", droppedFloats / 4);
            accelLen = 0;
            gps = new JSONArray();
            chunkStart = System.currentTimeMillis();
            return out;
        }
    }

    // ─── Real crash alerts ──────────────────────────────────────────────────

    private void onCrash(CrashRule.Hit hit) {
        if (!alertsOn || pendingSend != null) return;
        try {
            SmsReceipt.trip.reset(0);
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
        SmsReceipt.trip.reset(parts.size());
        for(String number:alertNumbers) {
            try {
                sms.sendMultipartTextMessage(number,null,parts,
                    SmsReceipt.trip.intents(this,number,false),SmsReceipt.trip.intents(this,number,true));
            } catch(Exception e) { SmsReceipt.trip.failed(number); }
        }
        reportSmsProgress();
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
            out.put("running", started);
            out.put("restored", restored);
            out.put("limited", limited());
            out.put("contactCount", alertNumbers.length);
            out.put("gpsRetries", gpsHealth.retries);
            out.put("gpsUsable", gpsHealth.usable(SystemClock.elapsedRealtime()));
            out.put("alerts", alertsOn);
            out.put("receipts",SmsReceipt.trip.rows());
            if (lastAlert != null) out.put("lastAlert", new JSONObject(lastAlert.toString()));
            out.put("samples", samples);
            out.put("buffered", accelLen / 4);
            if (lastFix != null) {
                out.put("speed", lastFix.hasSpeed() ? lastFix.getSpeed() : JSONObject.NULL);
                out.put("accuracy", lastFix.hasAccuracy() ? lastFix.getAccuracy() : JSONObject.NULL);
            }
            return out;
        }
    }

    @Override
    public void onDestroy() {
        started = false;
        handler.removeCallbacks(gpsWatch);
        handler.removeCallbacks(protectionWatch);
        if (pendingSend != null) {
            handler.removeCallbacks(pendingSend);
            ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).cancel(ALERT_NOTIFICATION_ID);
        }
        if (sensorManager != null) sensorManager.unregisterListener(this);
        unsubscribeGps();
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        instance = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
