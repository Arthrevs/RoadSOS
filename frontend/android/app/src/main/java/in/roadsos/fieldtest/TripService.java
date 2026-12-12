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
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import androidx.core.app.NotificationCompat;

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
    static final int NOTIFICATION_ID = 4107;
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
        startInForeground();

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
            .setContentTitle("RoadSOS is logging this trip")
            .setContentText("Record only. No alerts are sent.")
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

    JSONObject status() throws Exception {
        synchronized (lock) {
            JSONObject out = new JSONObject();
            out.put("running", true);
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
