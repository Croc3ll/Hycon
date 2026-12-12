package com.hycon.game;

import com.hypixel.hytale.protocol.packets.connection.PongType;
import com.hypixel.hytale.server.core.io.PacketHandler;
import com.hypixel.hytale.server.core.universe.PlayerRef;
import com.hypixel.hytale.server.core.universe.Universe;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

/**
 * Each online player's ping, once a minute, kept {@link #KEEP_DAYS} days for the profile's Ping
 * section. The value is Hytale's own measurement: the server pings every connection each second and
 * keeps a one-minute average, which smooths single hiccups the way a player experiences them.
 *
 * <p>One small file per player ({@code ping/<uuid>.log}, lines {@code time,ms}), appended to while
 * they play and trimmed when read and once a day, so players who never come back cost nothing.
 */
public final class PingLog {

    public static final int KEEP_DAYS = 14;
    private static final long KEEP_MS = TimeUnit.DAYS.toMillis(KEEP_DAYS);

    public record Sample(long time, int ms) {
    }

    private final Path dir;
    /** Each online player's newest one-minute ping, for the Players table; replaced every sample. */
    private volatile Map<UUID, Integer> latest = Map.of();

    public PingLog(Path dataDir) {
        this.dir = dataDir.resolve("ping");
    }

    /** Called every minute from the scheduler: one sample per online player. */
    public void sample() {
        long now = System.currentTimeMillis();
        Map<UUID, Integer> fresh = new HashMap<>();
        for (PlayerRef p : Universe.get().getPlayers()) {
            try {
                PacketHandler h = p.getPacketHandler();
                if (h == null) {
                    continue;
                }
                // Microseconds; the one-minute average period of Hytale's ping history.
                double us = h.getPingInfo(PongType.Raw).getPingMetricSet().getAverage(PacketHandler.PingInfo.ONE_MINUTE_INDEX);
                if (!(us > 0) || Double.isInfinite(us)) {
                    continue; // just joined: no measurement yet
                }
                int ms = (int) Math.round(us / 1000.0);
                fresh.put(p.getUuid(), ms);
                append(p.getUuid(), now, ms);
            } catch (RuntimeException | IOException ignored) {
                // a player leaving mid-sample, or a full disk; the next minute tries again
            }
        }
        latest = fresh;
    }

    /** The player's newest ping in milliseconds, or null before their first full minute online. */
    public Integer latest(UUID player) {
        return latest.get(player);
    }

    /** Samples newer than {@code since}, oldest first. Rewrites the file when old lines are dropped. */
    public synchronized List<Sample> read(UUID player, long since) throws IOException {
        Path f = file(player);
        if (!Files.exists(f)) {
            return List.of();
        }
        long cutoff = System.currentTimeMillis() - KEEP_MS;
        List<Sample> out = new ArrayList<>();
        List<String> keep = new ArrayList<>();
        boolean dropped = false;
        for (String line : Files.readAllLines(f, StandardCharsets.UTF_8)) {
            int comma = line.indexOf(',');
            try {
                long t = Long.parseLong(line.substring(0, comma));
                if (t < cutoff) {
                    dropped = true;
                    continue;
                }
                keep.add(line);
                if (t >= since) {
                    out.add(new Sample(t, Integer.parseInt(line.substring(comma + 1))));
                }
            } catch (RuntimeException e) {
                dropped = true; // damaged line
            }
        }
        if (dropped) {
            Files.write(f, keep, StandardCharsets.UTF_8);
        }
        return out;
    }

    private synchronized void append(UUID player, long time, int ms) throws IOException {
        Files.createDirectories(dir);
        Files.writeString(file(player), time + "," + ms + "\n", StandardCharsets.UTF_8,
                StandardOpenOption.CREATE, StandardOpenOption.APPEND);
    }

    /**
     * Trims every player's file, the ones nobody opens too, and deletes those with nothing left.
     * Run once a day off the game threads.
     */
    public void trimOld() {
        if (!Files.isDirectory(dir)) {
            return;
        }
        try (DirectoryStream<Path> files = Files.newDirectoryStream(dir, "*.log")) {
            for (Path f : files) {
                try {
                    String name = f.getFileName().toString();
                    trim(UUID.fromString(name.substring(0, name.length() - ".log".length())));
                } catch (IOException | RuntimeException ignored) {
                    // one unreadable or oddly named file must not stop the rest
                }
            }
        } catch (IOException | RuntimeException ignored) {
            // the folder could not be listed; tomorrow tries again
        }
    }

    /** One file at a time under the lock, so profiles and samples only wait for that one. */
    private synchronized void trim(UUID player) throws IOException {
        read(player, Long.MAX_VALUE);
        Path f = file(player);
        if (Files.exists(f) && Files.size(f) == 0) {
            Files.delete(f);
        }
    }

    private Path file(UUID player) {
        return dir.resolve(player + ".log");
    }
}
