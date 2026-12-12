package in.roadsos.fieldtest;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // App-local plugins must be registered before the bridge starts.
        registerPlugin(TripLoggerPlugin.class);
        registerPlugin(EmergencySmsPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
