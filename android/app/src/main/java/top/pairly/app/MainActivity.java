package top.pairly.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

/**
 * Single-screen UI: sign in, then a switch that starts/stops the foreground
 * location service.
 *
 * The permission ladder here is the part that most location apps get wrong, so
 * it is explicit rather than fire-and-forget:
 *   1. fine location      (runtime dialog)
 *   2. notifications      (Android 13+ needs it for the ongoing notification)
 *   3. background location — must be requested *after* the others and on
 *      Android 11+ the system only shows "Allow all the time" once the user has
 *      already granted foreground access, so we send them to app settings.
 *   4. battery optimisation exemption, because doze will otherwise throttle
 *      the service on OEM builds.
 */
public class MainActivity extends Activity {

    private static final int REQ_FINE = 1001;
    private static final int REQ_BG = 1002;
    private static final int REQ_NOTIF = 1003;

    private TextView statusView;
    private TextView detailView;
    private Button trackButton;
    private ScrollView authForm;
    private ScrollView mainPanel;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(buildUi());
        refresh();
    }

    @Override
    protected void onResume() {
        super.onResume();
        refresh();
    }

    // ------------------------------------------------------------------ UI

    private View buildUi() {
        ScrollView scroll = new ScrollView(this);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(20);
        root.setPadding(pad, pad, pad, pad);
        scroll.addView(root);

        TextView title = new TextView(this);
        title.setText("Pairly");
        title.setTextSize(26);
        title.setPadding(0, dp(8), 0, dp(4));
        root.addView(title);

        detailView = new TextView(this);
        detailView.setTextSize(14);
        detailView.setAlpha(0.7f);
        detailView.setPadding(0, 0, 0, dp(16));
        root.addView(detailView);

        // --- signed-out form
        authForm = new ScrollView(this);
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        authForm.addView(form);

        final EditText email = new EditText(this);
        email.setHint("you@example.com");
        email.setInputType(android.text.InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        email.setSingleLine(true);
        form.addView(email);

        final EditText pass = new EditText(this);
        pass.setHint("Password");
        pass.setInputType(android.text.InputType.TYPE_CLASS_TEXT
                | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
        pass.setSingleLine(true);
        form.addView(pass);

        Button signIn = new Button(this);
        signIn.setText("Sign in");
        signIn.setOnClickListener(v -> ApiClient.login(this,
                email.getText().toString().trim(),
                pass.getText().toString(),
                new ApiClient.Callback() {
                    @Override
                    public void onSuccess() {
                        runOnUiThread(() -> {
                            Toast.makeText(MainActivity.this, "Signed in", Toast.LENGTH_SHORT).show();
                            refresh();
                        });
                    }

                    @Override
                    public void onError(String message) {
                        runOnUiThread(() -> Toast.makeText(MainActivity.this, message, Toast.LENGTH_LONG).show());
                    }
                }));
        form.addView(signIn);

        TextView hint = new TextView(this);
        hint.setText("Debug build points at " + BuildConfig.API_BASE
                + "\n(10.0.2.2 is the host machine from an emulator)");
        hint.setTextSize(12);
        hint.setAlpha(0.6f);
        hint.setPadding(0, dp(10), 0, 0);
        form.addView(hint);
        root.addView(authForm);

        // --- signed-in panel
        mainPanel = new ScrollView(this);
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        mainPanel.addView(panel);

        statusView = new TextView(this);
        statusView.setTextSize(18);
        statusView.setPadding(0, 0, 0, dp(12));
        panel.addView(statusView);

        trackButton = new Button(this);
        trackButton.setOnClickListener(v -> toggleTracking());
        panel.addView(trackButton);

        Button perms = new Button(this);
        perms.setText("Fix permissions");
        perms.setOnClickListener(v -> requestPermissionLadder());
        panel.addView(perms);

        Button battery = new Button(this);
        battery.setText("Allow background (battery)");
        battery.setOnClickListener(v -> openBatterySettings());
        panel.addView(battery);

        Button signOut = new Button(this);
        signOut.setText("Sign out");
        signOut.setOnClickListener(v -> {
            stopTracking();
            Settings.clearSession(this);
            refresh();
        });
        panel.addView(signOut);

        root.addView(mainPanel);
        return scroll;
    }

    private void refresh() {
        boolean loggedIn = Settings.isLoggedIn(this);
        authForm.setVisibility(loggedIn ? View.GONE : View.VISIBLE);
        mainPanel.setVisibility(loggedIn ? View.VISIBLE : View.GONE);
        detailView.setText(loggedIn
                ? Settings.email(this)
                : "Share live location, arrivals and battery with one person.");

        UploadQueue q = new UploadQueue(this);
        int pending = q.pendingCount();
        boolean tracking = Settings.isTracking(this);
        statusView.setText(tracking ? "Tracking is ON" : "Tracking is OFF");
        trackButton.setText(tracking ? "Stop sharing" : "Start sharing");
        statusView.append("\n" + pending + " points waiting to upload"
                + "\nbackground location: " + (hasBackgroundLocation() ? "granted" : "not granted")
                + "\nbattery exemption: " + (isIgnoringBattery() ? "granted" : "not granted"));
    }

    // ------------------------------------------------------------ tracking

    private void toggleTracking() {
        if (Settings.isTracking(this)) {
            stopTracking();
            refresh();
            return;
        }
        if (!hasFineLocation()) {
            requestPermissionLadder();
            return;
        }
        Intent svc = new Intent(this, LocationService.class)
                .setAction(LocationService.ACTION_START);
        ContextCompat.startForegroundService(this, svc);
        Settings.setTracking(this, true);
        refresh();
    }

    private void stopTracking() {
        Intent svc = new Intent(this, LocationService.class)
                .setAction(LocationService.ACTION_STOP);
        startService(svc);
        Settings.setTracking(this, false);
    }

    // ----------------------------------------------------------- permissions

    /**
     * Ask in dependency order. Background location cannot be granted from a
     * dialog on Android 11+ unless foregound was granted first, so on those
     * versions we open the app settings page where "Allow all the time" lives.
     */
    private void requestPermissionLadder() {
        if (!hasFineLocation()) {
            ActivityCompat.requestPermissions(this,
                    new String[]{Manifest.permission.ACCESS_FINE_LOCATION,
                            Manifest.permission.ACCESS_COARSE_LOCATION},
                    REQ_FINE);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !hasNotifications()) {
            ActivityCompat.requestPermissions(this,
                    new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF);
            return;
        }
        if (!hasBackgroundLocation()) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ActivityCompat.requestPermissions(this,
                        new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION}, REQ_BG);
            }
            Toast.makeText(this, "Choose “Allow all the time” so tracking survives the screen going off",
                    Toast.LENGTH_LONG).show();
            return;
        }
        Toast.makeText(this, "All permissions granted", Toast.LENGTH_SHORT).show();
        refresh();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        // Walk straight to the next rung of the ladder.
        if (requestCode == REQ_FINE) {
            if (hasFineLocation()) requestPermissionLadder();
            else Toast.makeText(this, "Location permission is required", Toast.LENGTH_LONG).show();
        } else if (requestCode == REQ_NOTIF) {
            requestPermissionLadder();
        }
        refresh();
    }

    private boolean hasFineLocation() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasBackgroundLocation() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return hasFineLocation();
        return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasNotifications() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true;
        return ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED;
    }

    private boolean isIgnoringBattery() {
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
    }

    private void openBatterySettings() {
        try {
            Intent i = new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            i.setData(Uri.parse("package:" + getPackageName()));
            startActivity(i);
        } catch (Exception e) {
            startActivity(new Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
        }
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
