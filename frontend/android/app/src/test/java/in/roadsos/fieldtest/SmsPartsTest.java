package in.roadsos.fieldtest;

import static org.junit.Assert.*;
import java.util.ArrayList;
import java.util.Arrays;
import org.junit.Test;

public class SmsPartsTest {
    // What Android does on some phones when the text is not plain English.
    private static final SmsParts.Divider BROKEN = body -> { throw new SecurityException("getGroupIdLevel1"); };

    private static void assertSendable(String body) {
        ArrayList<String> parts = SmsParts.split(BROKEN, body);
        assertEquals(body, String.join("", parts));
        for (String part : parts) {
            assertFalse(part.isEmpty());
            assertTrue(part.length() <= SmsParts.MAX_UNITS);
            assertFalse("emoji cut in half", Character.isHighSurrogate(part.charAt(part.length() - 1)));
        }
    }

    @Test public void usesAndroidsOwnSplitWhenItWorks() {
        ArrayList<String> own = new ArrayList<>(Arrays.asList("a", "b"));
        assertSame(own, SmsParts.split(body -> own, "ab"));
    }

    @Test public void assameseNameIsStillSent() {
        assertSendable(CrashAlertMessage.build("প্ৰজ্ঞাদীপ শৰ্মা", 26.75, 94.2, 5f, 0));
    }

    @Test public void emojiAtEveryCutIsKeptWhole() {
        for (int pad = 0; pad <= SmsParts.MAX_UNITS; pad++) {
            StringBuilder body = new StringBuilder();
            for (int i = 0; i < pad; i++) body.append('x');
            for (int i = 0; i < 80; i++) body.append("🚨");
            assertSendable(body.toString());
        }
    }
}
