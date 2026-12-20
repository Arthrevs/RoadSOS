package in.roadsos.fieldtest;

import android.Manifest;
import android.os.Build;
import android.telephony.SmsManager;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;

import java.util.ArrayList;

/**
 * Sends the crash SOS text without the user pressing send, so the alert
 * still goes out when the rider cannot touch the phone. Permission is asked
 * for when contacts are saved, never at crash time.
 */
@CapacitorPlugin(
    name = "EmergencySms",
    permissions = { @Permission(alias = "sms", strings = { Manifest.permission.SEND_SMS }) }
)
public class EmergencySmsPlugin extends Plugin {

    @PluginMethod
    public void status(PluginCall call) {
        JSObject out = new JSObject();
        out.put("granted", getPermissionState("sms") == PermissionState.GRANTED);
        call.resolve(out);
    }

    @PluginMethod
    public void requestAccess(PluginCall call) {
        if (getPermissionState("sms") == PermissionState.GRANTED) {
            status(call);
            return;
        }
        requestPermissionForAlias("sms", call, "afterRequest");
    }

    @PermissionCallback
    private void afterRequest(PluginCall call) {
        status(call);
    }

    @PluginMethod
    public void receipts(PluginCall call) {
        JSObject result=new JSObject();
        result.put("id",SmsReceipt.direct.id);
        result.put("states",SmsReceipt.direct.rows());
        call.resolve(result);
    }

    @PluginMethod
    public void send(PluginCall call) {
        if (getPermissionState("sms") != PermissionState.GRANTED) {
            call.reject("SMS permission not granted");
            return;
        }
        String body = call.getString("body", "");
        JSArray numbers = call.getArray("numbers", new JSArray());
        if (body.isEmpty() || numbers.length() == 0) {
            call.reject("Nothing to send");
            return;
        }

        SmsManager sms = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
            ? getContext().getSystemService(SmsManager.class)
            : SmsManager.getDefault();
        ArrayList<String> parts = SmsParts.split(sms::divideMessage, body);

        SmsReceipt.direct.reset(parts.size());
        JSONArray sent = new JSONArray();
        JSONArray failed = new JSONArray();
        for (int i = 0; i < numbers.length(); i++) {
            String number = numbers.optString(i, "");
            if (number.isEmpty()) continue;
            try {
                sms.sendMultipartTextMessage(number, null, parts, SmsReceipt.direct.intents(getContext(),number,false), SmsReceipt.direct.intents(getContext(),number,true));
                sent.put(number);
            } catch (Exception e) {
                SmsReceipt.direct.failed(number);
                failed.put(number);
            }
        }
        JSObject out = new JSObject();
        out.put("id", SmsReceipt.direct.id);
        out.put("sent", sent);
        out.put("failed", failed);
        call.resolve(out);
    }
}
