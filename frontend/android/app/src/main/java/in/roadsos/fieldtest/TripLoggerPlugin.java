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
        // Real alerts are opt-in per trip; field-test trips leave them off.
        intent.putExtra("alerts", Boolean.TRUE.equals(call.getBoolean("alerts", false)));
        intent.putExtra("name", call.getString("name", ""));
        JSArray numbers = call.getArray("numbers", new JSArray());
        String[] list = new String[numbers.length()];
        for (int i = 0; i < numbers.length(); i++) list[i] = numbers.optString(i, "");
        intent.putExtra("numbers", list);
        ContextCompat.startForegroundService(getContext(), intent);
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
        getContext().stopService(new Intent(getContext(), TripService.class));
        try {
            call.resolve(last != null ? JSObject.fromJSONObject(last) : new JSObject());
        } catch (Exception e) {
            call.resolve(new JSObject());
        }
    }

    /** Opens the battery-optimisation list so testers can exempt the app. */
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        call.resolve();
    }
}
