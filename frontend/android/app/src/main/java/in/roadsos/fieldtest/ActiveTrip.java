package in.roadsos.fieldtest;

import android.content.Context;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** One private, non-backed-up snapshot, read only by a restarted active service. */
final class ActiveTrip {
    final boolean alerts;
    final String[] numbers;
    final String name;

    ActiveTrip(boolean enabled, String[] contacts, String rider) {
        if (enabled && (contacts == null || contacts.length == 0)) {
            throw new IllegalArgumentException("An alert trip needs an emergency contact");
        }
        alerts = enabled;
        numbers = enabled ? contacts.clone() : new String[0];
        name = enabled && rider != null ? rider : "";
        for (String number : numbers) {
            if (number == null || !number.matches("[+]?[0-9]+")) {
                throw new IllegalArgumentException("Check emergency contact numbers");
            }
        }
    }

    private static AtomicFile file(Context context) {
        return new AtomicFile(new File(context.getNoBackupFilesDir(), "active-trip.json"));
    }

    synchronized static void save(Context context, ActiveTrip trip) throws IOException, JSONException {
        JSONObject data = new JSONObject();
        data.put("alerts", trip.alerts);
        data.put("numbers", new JSONArray(trip.numbers));
        data.put("name", trip.name);
        AtomicFile file = file(context);
        FileOutputStream stream = file.startWrite();
        try {
            stream.write(data.toString().getBytes(StandardCharsets.UTF_8));
            file.finishWrite(stream);
        } catch (IOException e) {
            file.failWrite(stream);
            throw e;
        }
    }

    synchronized static ActiveTrip load(Context context) throws IOException, JSONException {
        JSONObject data = new JSONObject(new String(file(context).readFully(), StandardCharsets.UTF_8));
        JSONArray list = data.getJSONArray("numbers");
        String[] numbers = new String[list.length()];
        for (int i = 0; i < numbers.length; i++) numbers[i] = list.getString(i);
        return new ActiveTrip(data.getBoolean("alerts"), numbers, data.getString("name"));
    }

    synchronized static void clear(Context context) {
        file(context).delete();
    }
}
