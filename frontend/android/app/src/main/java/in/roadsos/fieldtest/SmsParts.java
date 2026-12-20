package in.roadsos.fieldtest;

import java.util.ArrayList;

/**
 * Splits an SOS into SMS parts without ever throwing.
 *
 * For long text with emoji or an Indian script, SmsManager.divideMessage reads
 * SIM details on some phones. That needs a phone permission this app does not
 * ask for, so it throws SecurityException, which used to close the app at the
 * moment it should have sent the SOS.
 */
final class SmsParts {

    interface Divider { ArrayList<String> divide(String body); }

    /** Fits one Unicode SMS part, with room for the joining header or a page number. */
    static final int MAX_UNITS = 64;

    private SmsParts() {}

    static ArrayList<String> split(Divider android, String body) {
        try {
            ArrayList<String> parts = android.divide(body);
            if (parts != null && !parts.isEmpty()) return parts;
        } catch (RuntimeException e) {
            // Fall through and split it here.
        }
        ArrayList<String> parts = new ArrayList<>();
        for (int from = 0; from < body.length();) {
            int to = Math.min(from + MAX_UNITS, body.length());
            if (to < body.length() && Character.isHighSurrogate(body.charAt(to - 1))) to--;
            parts.add(body.substring(from, to));
            from = to;
        }
        return parts;
    }
}
