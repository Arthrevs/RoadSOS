package in.roadsos.fieldtest;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

/** Bridge between the trip logger screen and TripService. */
@CapacitorPlugin(
    name = "TripLogger",
    permissions = {
        @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }),
        @Permission(alias = "notifications", strings = { "android.permission.POST_NOTIFICATIONS" }),
    }
)
public class TripLoggerPlugin extends Plugin {

    @PluginMethod
    public void readiness(PluginCall call) {
        android.content.Context c = getContext();
        JSObject r = new JSObject();
        android.location.LocationManager loc = c.getSystemService(android.location.LocationManager.class);
        android.hardware.SensorManager sensors = c.getSystemService(android.hardware.SensorManager.class);
        android.os.PowerManager power = c.getSystemService(android.os.PowerManager.class);
        android.app.NotificationManager notices = c.getSystemService(android.app.NotificationManager.class);
        r.put("gps", loc != null && loc.isProviderEnabled("gps"));
        r.put("location", getPermissionState("location") == PermissionState.GRANTED);
        r.put("motion", sensors != null && sensors.getDefaultSensor(android.hardware.Sensor.TYPE_ACCELEROMETER) != null);
        r.put("sms", ContextCompat.checkSelfPermission(c, Manifest.permission.SEND_SMS) == 0);
        android.telephony.TelephonyManager radio = c.getSystemService(android.telephony.TelephonyManager.class);
        r.put("sim", radio != null && radio.isSmsCapable() && radio.getSimState() == android.telephony.TelephonyManager.SIM_STATE_READY);
        r.put("notifications", notices != null && (Build.VERSION.SDK_INT < 24 || notices.areNotificationsEnabled()));
        r.put("unrestricted", power != null && power.isIgnoringBatteryOptimizations(c.getPackageName()));
        r.put("service", c.getPackageManager().resolveService(new Intent(c, TripService.class), 0) != null);
        call.resolve(r);
    }

    @PluginMethod
    public void prepare(PluginCall call) {
        requestAllPermissions(call, "afterPrepare");
    }

    @PermissionCallback
    private void afterPrepare(PluginCall call) { readiness(call); }

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestAllPermissions(call, "afterPermissions");
            return;
        }
        startService(call);
    }

    @PermissionCallback
    private void afterPermissions(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            call.reject("Location permission is needed to log a trip.");
            return;
        }
        startService(call);
    }

    private void startService(PluginCall call) {
        Intent intent = new Intent(getContext(), TripService.class);
        if (TripService.get() != null) {
            call.reject("A trip is already active. Resume or end it first.");
            return;
        }
        JSArray numbers = call.getArray("numbers", new JSArray());
        String[] list = new String[numbers.length()];
        for (int i = 0; i < numbers.length(); i++) list[i] = numbers.optString(i, "");
        try {
            ActiveTrip trip = new ActiveTrip(Boolean.TRUE.equals(call.getBoolean("alerts", false)),
                list, call.getString("name", ""));
            // Persist before Android can deliver or re-create the service.
            ActiveTrip.save(getContext(), trip);
            ContextCompat.startForegroundService(getContext(), intent);
        } catch (Exception e) {
            ActiveTrip.clear(getContext());
            call.reject("Cannot start monitoring. Check permissions and emergency contacts.", e);
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void drain(PluginCall call) {
        TripService service = TripService.get();
        if (service == null) {
            call.reject("Not logging");
            return;
        }
        try {
            call.resolve(JSObject.fromJSONObject(service.drain()));
        } catch (Exception e) {
            call.reject("Could not read sensor data", e);
        }
    }

    @PluginMethod
    public void status(PluginCall call) {
        TripService service = TripService.get();
        try {
            if (service == null) {
                JSObject out = new JSObject();
                out.put("running", false);
                call.resolve(out);
                return;
            }
            call.resolve(JSObject.fromJSONObject(service.status()));
        } catch (Exception e) {
            call.reject("Could not read status", e);
        }
    }

    /** Returns whatever was still buffered, then stops the service. */
    @PluginMethod
    public void stop(PluginCall call) {
        TripService service = TripService.get();
        JSONObject last = null;
        try {
            if (service != null) last = service.drain();
        } catch (Exception ignored) {
            // Stopping matters more than the last few seconds of data.
        }
        // Explicit stop must win even if the process dies before onDestroy.
        ActiveTrip.clear(getContext());
        getContext().stopService(new Intent(getContext(), TripService.class));
        try {
            call.resolve(last != null ? JSObject.fromJSONObject(last) : new JSObject());
        } catch (Exception e) {
            call.resolve(new JSObject());
        }
    }

    /**
     * Asks to exempt the app from battery optimisation with the one-tap system dialog. Phone
     * makers label their "background usage" switch as if it did this, but it does not.
     * Falls back to the system list if the dialog is unavailable or already granted.
     */
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        android.content.Context c = getContext();
        android.os.PowerManager power = c.getSystemService(android.os.PowerManager.class);
        Intent list = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (power != null && !power.isIgnoringBatteryOptimizations(c.getPackageName())) {
            try {
                c.startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    android.net.Uri.parse("package:" + c.getPackageName()))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                call.resolve();
                return;
            } catch (Exception ignored) {
                // Some phones remove the dialog. The list still works.
            }
        }
        c.startActivity(list);
        call.resolve();
    }
}
