package top.pairly.app;

import android.content.Context;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executors;

/**
 * Minimal HTTP client for the Pairly API: login, health, and the session
 * cookie that every other call rides on.
 *
 * No third-party HTTP library on purpose — one dependency fewer to audit, and
 * the API is three endpoints.
 */
public class ApiClient {

    private static final String TAG = "PairlyApi";
    private static final java.util.concurrent.ExecutorService IO =
            Executors.newSingleThreadExecutor();

    public interface Callback {
        void onSuccess();

        void onError(String message);
    }

    public static void login(final Context context, final String email,
                             final String password, final Callback cb) {
        IO.execute(() -> {
            HttpURLConnection conn = null;
            try {
                JSONObject body = new JSONObject();
                body.put("email", email);
                body.put("password", password);

                conn = open(context, "/api/auth/login", "POST");
                byte[] raw = body.toString().getBytes(StandardCharsets.UTF_8);
                conn.setFixedLengthStreamingMode(raw.length);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(raw);
                }

                int status = conn.getResponseCode();
                if (status == 200) {
                    String sid = extractCookie(conn.getHeaderField("Set-Cookie"));
                    String name = "";
                    try {
                        String resp = read(conn);
                        JSONObject json = new JSONObject(resp);
                        name = json.getJSONObject("user").optString("display_name", "");
                    } catch (Exception ignored) {
                        // a missing body must not block a valid login
                    }
                    if (sid == null) {
                        cb.onError("Server did not return a session");
                        return;
                    }
                    Settings.setSession(context, sid, email, name);
                    cb.onSuccess();
                } else if (status == 401) {
                    cb.onError("Email or password does not match");
                } else {
                    cb.onError("Login failed (" + status + ")");
                }
            } catch (Exception e) {
                Log.w(TAG, "login failed", e);
                cb.onError("Network error: " + e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    /** Cheap reachability probe used by the diagnostics panel. */
    public static void health(final Context context, final Callback cb) {
        IO.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = open(context, "/healthz", "GET");
                int status = conn.getResponseCode();
                if (status == 200) cb.onSuccess();
                else cb.onError("health returned " + status);
            } catch (Exception e) {
                cb.onError(e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    private static HttpURLConnection open(Context context, String path, String method)
            throws Exception {
        URL url = new URL(Settings.apiBase(context) + path);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(15000);
        conn.setRequestProperty("Content-Type", "application/json");
        String sid = Settings.sessionId(context);
        if (sid != null) conn.setRequestProperty("Cookie", "sid=" + sid);
        return conn;
    }

    private static String read(HttpURLConnection conn) throws Exception {
        try (BufferedReader r = new BufferedReader(
                new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = r.readLine()) != null) sb.append(line);
            return sb.toString();
        }
    }

    /** Pull "sid=..." out of a Set-Cookie header. */
    static String extractCookie(String setCookie) {
        if (setCookie == null) return null;
        for (String part : setCookie.split(";")) {
            String p = part.trim();
            if (p.startsWith("sid=")) return p.substring(4);
        }
        return null;
    }
}
