package top.pairly.app;

import android.content.Context;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.zip.GZIPOutputStream;

/**
 * Offline-first uploader.
 *
 * Points are appended to a line-delimited file the instant they arrive, so a
 * process death, a reboot or a flat battery loses nothing. A background loop
 * drains that file in batches, and only removes the lines it actually saw
 * acknowledged.
 *
 * This is the piece that makes a presence app honest: the server's view must
 * converge on the phone's history even across airplane mode.
 */
public class UploadQueue {

    private static final String TAG = "PairlyQueue";
    private static final int MAX_BATCH = 100;
    /** Beyond this the file is trimmed so a long offline stint cannot fill the disk. */
    private static final int MAX_PENDING = 5000;

    private final Context context;
    private final File spool;
    private ScheduledExecutorService loop;
    private volatile boolean flushing = false;

    public UploadQueue(Context context) {
        this.context = context.getApplicationContext();
        this.spool = new File(this.context.getFilesDir(), "points.ndjson");
    }

    public synchronized void enqueue(Point p) {
        if (p == null) return;
        try (FileOutputStream out = new FileOutputStream(spool, true)) {
            out.write((p.toJson() + "\n").getBytes(StandardCharsets.UTF_8));
        } catch (IOException e) {
            Log.e(TAG, "could not spool point", e);
        }
        trimIfHuge();
    }

    public void start() {
        if (loop != null && !loop.isShutdown()) return;
        loop = Executors.newSingleThreadScheduledExecutor();
        loop.scheduleWithFixedDelay(this::flushSafely, 5, 20, TimeUnit.SECONDS);
    }

    public void stop() {
        if (loop != null) {
            loop.shutdownNow();
            loop = null;
        }
    }

    public void flushAsync() {
        if (loop != null && !loop.isShutdown()) loop.execute(this::flushSafely);
        else new Thread(this::flushSafely).start();
    }

    private void flushSafely() {
        if (flushing) return;
        flushing = true;
        try {
            flush();
        } catch (Exception e) {
            Log.w(TAG, "flush failed: " + e.getMessage());
        } finally {
            flushing = false;
        }
    }

    /** Send one batch. Returns the number of points acknowledged. */
    public synchronized int flush() throws IOException {
        if (!Settings.isLoggedIn(context)) return 0;
        if (!spool.exists()) return 0;

        List<String> lines = readAll();
        if (lines.isEmpty()) return 0;

        List<String> batch = lines.subList(0, Math.min(MAX_BATCH, lines.size()));
        String payload = buildPayload(batch);

        int status = post(payload);
        if (status >= 200 && status < 300) {
            rewriteRemaining(lines, batch.size());
            return batch.size();
        }
        if (status == 401) {
            Settings.clearSession(context);
        }
        Log.w(TAG, "upload rejected with " + status + ", keeping " + lines.size() + " points");
        return 0;
    }

    private String buildPayload(List<String> batch) {
        StringBuilder sb = new StringBuilder(batch.size() * 90 + 64);
        sb.append("{\"points\":[");
        for (int i = 0; i < batch.size(); i++) {
            if (i > 0) sb.append(',');
            String line = batch.get(i).trim();
            sb.append(line.isEmpty() ? "{}" : line);
        }
        sb.append("]}");
        return sb.toString();
    }

    private int post(String payload) throws IOException {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(Settings.apiBase(context) + "/api/locations");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(15000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Accept-Encoding", "gzip");
            String sid = Settings.sessionId(context);
            if (sid != null) conn.setRequestProperty("Cookie", "sid=" + sid);

            byte[] raw = payload.getBytes(StandardCharsets.UTF_8);
            // Gzip anything sizeable: these are long, repetitive JSON rows and
            // compresses about 6x, which matters on a mobile uplink.
            if (raw.length > 512) {
                java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                try (GZIPOutputStream gz = new GZIPOutputStream(bos)) {
                    gz.write(raw);
                }
                conn.setRequestProperty("Content-Encoding", "gzip");
                raw = bos.toByteArray();
            }
            conn.setFixedLengthStreamingMode(raw.length);
            conn.getOutputStream().write(raw);
            return conn.getResponseCode();
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private List<String> readAll() throws IOException {
        List<String> out = new ArrayList<>();
        try (FileInputStream in = new FileInputStream(spool)) {
            byte[] buf = new byte[8192];
            StringBuilder sb = new StringBuilder();
            int n;
            while ((n = in.read(buf)) > 0) {
                sb.append(new String(buf, 0, n, StandardCharsets.UTF_8));
            }
            for (String line : sb.toString().split("\n")) {
                if (!line.trim().isEmpty()) out.add(line);
            }
        }
        return out;
    }

    private void rewriteRemaining(List<String> all, int acked) throws IOException {
        if (acked >= all.size()) {
            //noinspection ResultOfMethodCallIgnored
            spool.delete();
            return;
        }
        StringBuilder sb = new StringBuilder();
        for (int i = acked; i < all.size(); i++) sb.append(all.get(i)).append('\n');
        try (FileOutputStream out = new FileOutputStream(spool, false)) {
            out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        }
    }

    private void trimIfHuge() {
        try {
            List<String> all = readAll();
            if (all.size() <= MAX_PENDING) return;
            List<String> keep = all.subList(all.size() - MAX_PENDING, all.size());
            StringBuilder sb = new StringBuilder();
            for (String l : keep) sb.append(l).append('\n');
            try (FileOutputStream out = new FileOutputStream(spool, false)) {
                out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
            }
            Log.w(TAG, "spool trimmed to " + MAX_PENDING + " points");
        } catch (IOException ignored) {
            // trimming is best-effort
        }
    }

    public int pendingCount() {
        try {
            return readAll().size();
        } catch (IOException e) {
            return -1;
        }
    }
}
