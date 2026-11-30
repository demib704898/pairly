package top.pairly.app;

/** Tiny helpers that do not deserve their own file. */
public class Maybe {

    /**
     * Flush at most once every 30 s from the hot location callback path; the
     * UploadQueue's own timer handles the steady state.
     */
    public static void flushIfDue(UploadQueue queue) {
        long now = System.currentTimeMillis();
        if (now - lastFlush < 30_000L) return;
        lastFlush = now;
        queue.flushAsync();
    }

    private static long lastFlush = 0L;
}
