package in.roadsos.fieldtest;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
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

    static TripService get() {
        return instance;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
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
        }

        sensorManager = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        Sensor accelerometer = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        if (accelerometer != null) {
            // ~60 Hz, close to what Chrome delivers to devicemotion.
            sensorManager.registerListener(this, accelerometer, 16_667);
        }

        locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        try {
            locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, this, Looper.getMainLooper());
        } catch (SecurityException | IllegalArgumentException ignored) {
            // Without GPS the trip still records motion; the web layer shows 0 km.
        }
        return START_STICKY;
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
        long now = System.currentTimeMillis();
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
        CrashRule.Hit hit = rule.onAccel(CrashRule.gForce(event.values[0], event.values[1], event.values[2]), now);
        if (hit != null) onCrash(hit);
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {}

    @Override
    public void onLocationChanged(Location location) {
        try {
            JSONObject fix = new JSONObject();
            fix.put("t", location.getTime());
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
        if (location.hasSpeed()) {
            CrashRule.Hit hit = rule.onGps(location.getSpeed() * 3.6, location.getTime(), System.currentTimeMillis());
            if (hit != null) onCrash(hit);
        }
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
        int sent = 0;
        boolean allowed = ContextCompat.checkSelfPermission(this, Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED;
        if (allowed && alertNumbers.length > 0) {
            String body = CrashAlertMessage.build(riderName, lat, lon, acc, System.currentTimeMillis());
            SmsManager sms = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                ? getSystemService(SmsManager.class)
                : SmsManager.getDefault();
            ArrayList<String> parts = sms.divideMessage(body);
            for (String number : alertNumbers) {
                try {
                    sms.sendMultipartTextMessage(number, null, parts, null, null);
                    sent++;
                } catch (Exception ignored) {
                    // Try the remaining contacts.
                }
            }
        }
        setAlertState(sent > 0 ? "sent" : "failed", sent);
        updateAlertNotification(
            sent > 0 ? "Emergency SMS sent" : "Could not send emergency SMS",
            sent > 0 ? "Sent to " + sent + " of " + alertNumbers.length + " contacts with your location." : "Call 112 now if you need help.");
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
                out.put("speed", lastFix.hasSpeed() ? lastFix.getSpeed() : JSONObject.NULL);
                out.put("accuracy", lastFix.hasAccuracy() ? lastFix.getAccuracy() : JSONObject.NULL);
            }
            return out;
        }
    }

    @Override
    public void onDestroy() {
        if (pendingSend != null) handler.removeCallbacks(pendingSend);
        if (sensorManager != null) sensorManager.unregisterListener(this);
        if (locationManager != null) locationManager.removeUpdates(this);
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        instance = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
