package top.pairly.app;

import android.content.Context;
import android.content.SharedPreferences;

/** SharedPreferences wrapper for session + tracking state. */
public class Settings {

    private static final String PREFS = "pairly";
    private static final String K_SID = "sid";
    private static final String K_EMAIL = "email";
    private static final String K_NAME = "display_name";
    private static final String K_TRACKING = "tracking";
    private static final String K_API = "api_base";

    private static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static String sessionId(Context c) {
        return prefs(c).getString(K_SID, null);
    }

    public static void setSession(Context c, String sid, String email, String name) {
        prefs(c).edit()
                .putString(K_SID, sid)
                .putString(K_EMAIL, email)
                .putString(K_NAME, name)
                .apply();
    }

    public static void clearSession(Context c) {
        prefs(c).edit().remove(K_SID).apply();
    }

    public static boolean isLoggedIn(Context c) {
        String sid = sessionId(c);
        return sid != null && !sid.isEmpty();
    }

    public static String email(Context c) {
        return prefs(c).getString(K_EMAIL, "");
    }

    public static String displayName(Context c) {
        return prefs(c).getString(K_NAME, "");
    }

    public static boolean isTracking(Context c) {
        return prefs(c).getBoolean(K_TRACKING, false);
    }

    public static void setTracking(Context c, boolean on) {
        prefs(c).edit().putBoolean(K_TRACKING, on).apply();
    }

    public static String apiBase(Context c) {
        return prefs(c).getString(K_API, BuildConfig.API_BASE);
    }

    public static void setApiBase(Context c, String base) {
        prefs(c).edit().putString(K_API, base).apply();
    }
}
