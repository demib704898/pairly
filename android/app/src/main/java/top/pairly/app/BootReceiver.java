package top.pairly.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Log;

import androidx.core.content.ContextCompat;

/**
 * Puts tracking back after a reboot or an app update, but only if the user had
 * it switched on. Android does not do this for you and a presence app that
 * silently stops after a restart is worse than no app.
 */
public class BootReceiver extends BroadcastReceiver {

    private static final String TAG = "PairlyBoot";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            return;
        }
        if (!Settings.isTracking(context) || !Settings.isLoggedIn(context)) {
            Log.i(TAG, "tracking was off before reboot, not restarting");
            return;
        }
        Log.i(TAG, "restarting tracking after " + action);
        Intent svc = new Intent(context, LocationService.class)
                .setAction(LocationService.ACTION_START);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ContextCompat.startForegroundService(context, svc);
        } else {
            context.startService(svc);
        }
    }
}
