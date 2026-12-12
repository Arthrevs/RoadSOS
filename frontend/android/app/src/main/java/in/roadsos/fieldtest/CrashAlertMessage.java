package in.roadsos.fieldtest;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** The SMS the background service sends when nobody cancels a crash alert. */
final class CrashAlertMessage {

    private CrashAlertMessage() {}

    static String build(String name, Double lat, Double lon, Float accuracyM, long atMs) {
        String who = (name == null || name.trim().isEmpty()) ? "the rider" : name.trim();
        String time = new SimpleDateFormat("HH:mm", Locale.US).format(new Date(atMs));
        StringBuilder sb = new StringBuilder();
        sb.append("EMERGENCY: RoadSOS detected a possible road crash for ").append(who)
            .append(" at ").append(time).append(" and no one cancelled it. ");
        if (lat != null && lon != null) {
            sb.append("Location: https://maps.google.com/?q=")
                .append(String.format(Locale.US, "%.5f,%.5f", lat, lon));
            if (accuracyM != null) sb.append(String.format(Locale.US, " (within %d m)", Math.round(accuracyM)));
            sb.append(". ");
        } else {
            sb.append("Location unavailable. ");
        }
        sb.append("Please call them now. If no answer, call 112.");
        return sb.toString();
    }
}
