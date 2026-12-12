package com.hycon;

import com.hypixel.hytale.logger.HytaleLogger;
import com.hypixel.hytale.server.core.HytaleServer;
import com.hypixel.hytale.server.core.Message;
import com.hypixel.hytale.server.core.event.events.player.PlayerChatEvent;
import com.hypixel.hytale.server.core.event.events.player.PlayerConnectEvent;
import com.hypixel.hytale.server.core.event.events.player.PlayerDisconnectEvent;
import com.hypixel.hytale.server.core.universe.Universe;
import com.hypixel.hytale.server.core.plugin.JavaPlugin;
import com.hypixel.hytale.server.core.plugin.JavaPluginInit;
import com.hycon.api.Callers;
import com.hycon.api.HyconApi;
import com.hycon.audit.AuditLog;
import com.hycon.auth.AdminStore;
import com.hycon.auth.LoginLimiter;
import com.hycon.auth.Sessions;
import com.hycon.commands.HyconCommand;
import com.hycon.config.HyconConfig;
import com.hycon.config.LiveConfig;
import com.hycon.game.ConsoleRunner;
import com.hycon.game.KnownPlayers;
import com.hycon.game.LogTap;
import com.hycon.game.Moderation;
import com.hycon.game.ChatLog;
import com.hycon.game.KillLog;
import com.hycon.game.Reports;
import com.hycon.game.BugReports;
import com.hycon.commands.BugCommand;
import com.hycon.web.BugRoutes;
import com.hycon.web.ChatRoutes;
import com.hycon.web.GeoRoutes;
import com.hycon.web.ConsoleRoutes;
import com.hycon.game.GeoIp;
import com.hycon.game.Ties;
import com.hycon.commands.ReportCommand;
import com.hycon.web.IntelRoutes;
import com.hycon.game.StaffWatch;
import com.hycon.game.PingLog;
import com.hycon.game.PlayerRecords;
import com.hycon.analytics.ActivitySection;
import com.hycon.analytics.WorldSection;
import com.hycon.game.PlayerActivity;
import com.hycon.game.PositionLog;
import com.hycon.analytics.AnalyticsPanel;
import com.hycon.analytics.Samples;
import com.hycon.web.AuthRoutes;
import com.hycon.web.GameRoutes;
import com.hycon.web.SyncRoutes;
import com.hycon.sync.BanSync;
import com.hycon.sync.ShareServer;
import com.hycon.sync.SharingStore;
import com.hycon.web.WebServer;
import com.hycon.perf.LagCommand;
import com.hycon.perf.Perf;
import com.hycon.perf.PerformancePanel;

import javax.annotation.Nonnull;
import java.io.IOException;
import java.nio.file.Path;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.logging.Level;

/**
 * Entry point. {@link #setup()} reads the config and accounts and registers the command;
 * {@link #start()} opens the web panel; {@link #shutdown()} closes it. If the panel can't start
 * (port taken, bad config) the server keeps running without it.
 */
public final class HyconPlugin extends JavaPlugin {

    /** Who hears about new Hycon releases on join. Operators have every permission. */
    private static final String UPDATE_NOTICE_PERMISSION = "hycon.updates.notify";
    /** How often hycon.json is checked for edits. */
    private static final int CONFIG_CHECK_SECONDS = 5;
    private static HyconPlugin instance;

    private HyconConfig config;
    private LiveConfig liveConfig;
    private ScheduledFuture<?> configWatch;
    private AdminStore admins;
    private AuditLog audit;
    private KnownPlayers known;
    private PlayerRecords records;
    private Samples samples;
    private SharingStore sharing;
    private BanSync banSync;
    private ShareServer shareServer;
    private ScheduledFuture<?> sampler;
    private PingLog pingLog;
    private StaffWatch staffWatch;
    private com.hycon.auth.PluginAccounts pluginAccounts;
    private KillLog killLog;
    private ChatLog chatLog;
    private PlayerActivity activity;
    private PositionLog positions;
    private Reports reports;
    private com.hycon.game.Schedule schedule;
    private com.hycon.game.Mutes mutes;
    private com.hycon.game.Presets presets;
    private BugReports bugs;
    private Ties ties;
    private GeoIp geo;
    private ScheduledFuture<?> pingSampler;
    private ScheduledFuture<?> positionSampler;
    private LogTap logTap;
    private Sessions sessions;
    private WebServer web;
    private ScheduledFuture<?> housekeeping;
    private ScheduledFuture<?> logTrim;
    /** Minutes after start before the first daily trim of the position and ping files. */
    private static final int LOG_TRIM_FIRST_MINUTES = 5;
    /**
     * Hycon's own thread for the timed saves and samples. Hytale's scheduler is one thread for the whole server, so
     * writing files there held up every other plugin's timers.
     */
    private ExecutorService io;
    private ScheduledFuture<?> geoRefresh;
    private UpdateCheck updates;
    /** The always-on profiler; null when hycon.json turns it off. */
    private Perf perf;

    public HyconPlugin(@Nonnull JavaPluginInit init) {
        super(init);
        instance = this;
    }

    public static HyconPlugin get() {
        return instance;
    }

    @Override
    protected void setup() {
        // In setup, not start: the limits are read once, before any plugin opens a web server.
        WebServer.limitSlowClients();
        HyconApi.setWarnings(message -> getLogger().at(Level.WARNING).log("%s", message));
        Path dir = getDataDirectory();
        try {
            liveConfig = new LiveConfig(dir);
            config = liveConfig.get();
        } catch (IOException e) {
            throw new IllegalStateException("Hycon could not read hycon.json: " + e.getMessage(), e);
        }
        admins = new AdminStore(dir);
        audit = new AuditLog(dir);
        known = new KnownPlayers(dir);
        known.load();
        records = new PlayerRecords(dir);
        samples = new Samples(dir);
        pingLog = new PingLog(dir);
        killLog = new KillLog(dir);
        getEntityStoreRegistry().registerSystem(killLog.new Tracker());
        chatLog = new ChatLog(dir);
        mutes = new com.hycon.game.Mutes(dir);
        presets = new com.hycon.game.Presets(dir);
        // First, so a muted player's line is cancelled before any plugin formats, translates or sends it.
        getEventRegistry().registerAsyncGlobal(com.hypixel.hytale.event.EventPriority.FIRST, PlayerChatEvent.class, f -> f.thenApply(e -> {
            mutes.onChat(e);
            return e;
        }));
        getEventRegistry().registerAsyncGlobal(PlayerChatEvent.class, f -> f.thenApply(e -> {
            chatLog.onChat(e);
            return e;
        }));
        activity = new PlayerActivity(dir);
        activity.systems().forEach(getEntityStoreRegistry()::registerSystem);
        positions = new PositionLog(dir);
        sharing = new SharingStore(dir);
        getCommandRegistry().registerCommand(new HyconCommand());
        reports = new Reports(dir);
        ties = new Ties(dir);
        geo = new GeoIp(dir);
        getCommandRegistry().registerCommand(new ReportCommand(reports, known));
        bugs = new BugReports(dir);
        bugs.startLogCapture();
        getCommandRegistry().registerCommand(new BugCommand(bugs));
        // Game editions on profiles, and staff alerts for unusual accounts (see StaffWatch).
        staffWatch = new StaffWatch(dir, getLogger(), audit);
        staffWatch.start();
        // Joins and leaves keep the player directory's "last seen" current.
        getEventRegistry().registerAsync(PlayerConnectEvent.class, f -> f.thenApply(e -> {
            staffWatch.joined(e.getPlayerRef().getUuid()); // only now, with the token checked, are its entitlements kept
            known.joined(e.getPlayerRef().getUuid(), e.getPlayerRef().getUsername(), e.getWorld() == null ? null : e.getWorld().getName());
            ties.joined(e.getPlayerRef().getUuid(), address(e.getPlayerRef()));
            if (config.geoIp()) {
                geo.joined(e.getPlayerRef().getUuid(), address(e.getPlayerRef()));
            }
            if (io != null) {
                // Read the activity file now, off the game threads, not at the player's first block.
                java.util.UUID joining = e.getPlayerRef().getUuid();
                onIo(() -> activity.preload(joining));
            }
            return e;
        }));
        getEventRegistry().registerGlobal(PlayerConnectEvent.class, e -> {
            String update = updates == null ? null : updates.notice();
            if (update != null && e.getPlayerRef().hasPermission(UPDATE_NOTICE_PERMISSION)) {
                e.getPlayerRef().sendMessage(Message.raw(update).color("#FFAA00"));
            }
        });
        if (config.profiler()) {
            perf = new Perf(dir, getLogger(), liveConfig::get);
            getEntityStoreRegistry().registerSystem(perf.heartbeat());
            getCommandRegistry().registerCommand(new LagCommand(perf));
        }
        getEventRegistry().registerGlobal(PlayerDisconnectEvent.class, e -> known.left(e.getPlayerRef().getUuid(), e.getPlayerRef().getUsername()));
    }

    @Override
    protected void start() {
        HytaleLogger log = getLogger();
        updates = new UpdateCheck(String.valueOf(getManifest().getVersion()), log);
        updates.start();
        // The profiler runs even with the panel off: /lag and the alerts still work.
        if (perf != null) {
            perf.start();
        }
        if (!config.enabled()) {
            log.at(Level.INFO).log("Hycon panel is turned off in hycon.json");
            return;
        }
        try {
            boolean created = admins.load();
            audit.open();
            records.open();
            samples.open();
            sharing.load();
            killLog.open();
            chatLog.open();
            reports.load();
            mutes.load();
            presets.load();
            bugs.load();
            ties.load();
            geo.load();
            positions.load();
            if (created) {
                log.at(Level.WARNING).log("Hycon first start: log in at %s as '%s' with password '%s' (from this machine) and choose a new password.",
                        address(), AdminStore.DEFAULT_NAME, AdminStore.DEFAULT_PASSWORD);
            }
        } catch (IOException | IllegalArgumentException e) {
            ((HytaleLogger.Api) log.at(Level.SEVERE).withCause(e)).log("Hycon could not read admins.json; panel not started");
            return;
        }

        logTap = new LogTap(config.logLines());
        logTap.install();
        sessions = new Sessions(config.sessionIdleMs(), config.sessionMaxMs());
        sessions.rememberIn(getDataDirectory());
        Moderation moderation = new Moderation(known);
        try {
            web = new WebServer(liveConfig, sessions, admins, getLogger());
            new AuthRoutes(web, admins, sessions, new LoginLimiter(config.loginAttempts(), config.loginWindowMs()), audit).register();
            ConsoleRunner consoleRunner = new ConsoleRunner(() -> liveConfig.get().blockedCommands());
            new GameRoutes(web, moderation, consoleRunner, logTap, audit, admins, known, records, sharing, pingLog, killLog, mutes, presets).register();
            new IntelRoutes(web, reports, ties, killLog, known, moderation, sharing, records, audit).register();
            new GeoRoutes(web, geo, known, moderation, pingLog, () -> liveConfig.get().serverLocation()).register();
            new BugRoutes(web, bugs, audit).register();
            new ChatRoutes(web, chatLog, moderation).register();
            com.hycon.game.AmpClient amp = new com.hycon.game.AmpClient(liveConfig);
            new ConsoleRoutes(web, logTap, audit, consoleRunner, amp).register();
            schedule = new com.hycon.game.Schedule(getDataDirectory(), log, () -> restartServer(amp), text -> {
                logTap.addText("[Hycon] " + text);
                audit.record("Schedule", "-", "server.restart", "", text, true);
            });
            schedule.load();
            new com.hycon.web.ScheduleRoutes(web, schedule, consoleRunner, amp, audit).register();
            banSync = new BanSync(sharing, known, audit);
            shareServer = new ShareServer(sharing, banSync, audit, new LoginLimiter(config.loginAttempts(), config.loginWindowMs()),
                    config.shareBindAddress(), config.sharePort());
            new SyncRoutes(web, sharing, banSync, shareServer, audit).register();
            new com.hycon.web.SecurityRoutes(web, liveConfig, admins, shareServer, () -> updates == null ? null : updates.notice(),
                    () -> pluginAccounts == null ? Set.of() : pluginAccounts.refused()).register();
            web.start();
        } catch (IOException e) {
            ((HytaleLogger.Api) log.at(Level.SEVERE).withCause(e)).log("Hycon could not start the panel on %s:%d (see hycon.json)",
                    config.bindAddress(), config.port());
            web = null;
            return;
        }
        // Ties keeps plain maps behind its own lock; copy the answer out under it.
        HyconApi.setClearedAt(records::clearedAt);
        HyconApi.setLinks(player -> {
            synchronized (ties) {
                return Set.copyOf(ties.sameConnection(player));
            }
        });
        HyconApi.setRecorder((player, type, by, reason, detail) -> records.record(player,
                "WARN".equalsIgnoreCase(type) ? PlayerRecords.Type.WARN : PlayerRecords.Type.NOTE, by, reason, detail));
        pluginAccounts = new com.hycon.auth.PluginAccounts(admins, sessions, audit, liveConfig, getLogger());
        HyconApi.setAccounts(pluginAccounts);
        HyconApi.register(new AnalyticsPanel(samples, known, positions));
        if (perf != null) {
            HyconApi.register(new PerformancePanel(perf));
        }
        HyconApi.registerProfileSection(new WorldSection(positions, activity));
        HyconApi.registerProfileSection(new ActivitySection(known, pingLog, killLog, records, reports));
        HyconApi.registerProfileSection(new com.hycon.analytics.RiskSection(known, records, reports, ties, moderation));
        banSync.start();
        schedule.start();
        shareServer.update(); // opens the share port only if share keys exist
        if (shareServer.error() != null) {
            log.at(Level.WARNING).log("Hycon: %s", shareServer.error());
        }
        io = Executors.newSingleThreadExecutor(Thread.ofPlatform().name("Hycon-IO").daemon().factory());
        sampler = HytaleServer.get().getTaskScheduler().scheduleAtFixedRate(() -> onIo(() -> {
            Runtime rt = Runtime.getRuntime();
            samples.add(Universe.get().getPlayers().size(), (int) ((rt.totalMemory() - rt.freeMemory()) >> 20));
        }), 0, Samples.INTERVAL_MS, TimeUnit.MILLISECONDS);
        pingSampler = HytaleServer.get().getTaskScheduler().scheduleAtFixedRate(() -> onIo(pingLog::sample), 1, 1, TimeUnit.MINUTES);
        positionSampler = HytaleServer.get().getTaskScheduler().scheduleAtFixedRate(() -> onIo(positions::sample),
                PositionLog.SAMPLE_SECONDS, PositionLog.SAMPLE_SECONDS, TimeUnit.SECONDS);
        // Players saved before Hycon was installed, so they can be searched too.
        Path playersDir = Universe.get().getPath().resolve("players");
        Thread.ofVirtual().name("Hycon-PlayerImport").start(() -> known.importSaved(playersDir));
        if (config.geoIp()) {
            // The location database is a ~60 MB download, fetched once a month in the background.
            geoRefresh = HytaleServer.get().getTaskScheduler().scheduleAtFixedRate(() -> Thread.ofVirtual().name("Hycon-GeoIp").start(() -> {
                try {
                    geo.refresh();
                } catch (Exception | LinkageError e) {
                    log.at(Level.WARNING).log("Hycon: could not download the location database (%s); the globe stays empty until it can", e.getMessage());
                }
            }), 0, 1, TimeUnit.DAYS);
        }
        housekeeping = HytaleServer.get().getTaskScheduler().scheduleAtFixedRate(() -> onIo(() -> {
            sessions.sweep();
            known.saveIfChanged();
            ties.saveIfChanged();
            geo.saveIfChanged();
            positions.saveIfChanged();
            activity.save(onlineIds());
            killLog.flush();
        }), 1, 1, TimeUnit.MINUTES);
        // Position and ping files are otherwise trimmed only when staff open that player's profile.
        logTrim = HytaleServer.get().getTaskScheduler().scheduleAtFixedRate(() -> onIo(() -> {
            positions.trimOld();
            pingLog.trimOld();
        }), LOG_TRIM_FIRST_MINUTES, TimeUnit.DAYS.toMinutes(1), TimeUnit.MINUTES);

        configWatch = HytaleServer.get().getTaskScheduler().scheduleAtFixedRate(() -> onIo(this::reloadConfig),
                CONFIG_CHECK_SECONDS, CONFIG_CHECK_SECONDS, TimeUnit.SECONDS);

        log.at(Level.INFO).log("Hycon panel: %s", address());
        if (!config.loopbackOnly()) {
            log.at(Level.WARNING).log("Hycon panel listens on %s, not only this machine. Use HTTPS in front of it and a firewall.",
                    config.bindAddress());
        }
    }

    /** Applies edits to hycon.json without a restart. Options only read at start-up say so in the log. */
    private void reloadConfig() {
        try {
            switch (liveConfig.reloadIfChanged()) {
                case RELOADED -> getLogger().at(Level.INFO).log("Hycon: hycon.json changed and is now in use");
                case NEEDS_RESTART -> getLogger().at(Level.INFO).log(
                        "Hycon: hycon.json changed. The address, ports, sessions, login limits, LogLines and GeoIp apply after a restart");
                case NONE -> {
                }
            }
        } catch (IOException e) {
            getLogger().at(Level.WARNING).log("Hycon: could not read the edited hycon.json (%s); the last good settings stay", e.getMessage());
        }
    }

    /** Runs a timed job on Hycon's IO thread; one that fails is logged and the next round tries again. */
    private void onIo(Runnable job) {
        try {
            io.execute(() -> {
                try {
                    job.run();
                } catch (RuntimeException e) {
                    getLogger().at(Level.WARNING).log("Hycon: a timed save or sample failed: %s", e);
                }
            });
        } catch (java.util.concurrent.RejectedExecutionException e) {
            // shutting down: the final saves run in shutdown()
        }
    }

    @Override
    protected void shutdown() {
        if (perf != null) {
            perf.stop();
        }
        if (staffWatch != null) {
            staffWatch.stop();
        }
        if (updates != null) {
            updates.stop();
        }
        if (bugs != null) {
            bugs.stopLogCapture();
        }
        if (banSync != null) {
            banSync.stop();
            if (schedule != null) {
                schedule.stop();
            }
        }
        if (shareServer != null) {
            shareServer.stop();
        }
        if (sampler != null) {
            sampler.cancel(false);
        }
        if (pingSampler != null) {
            pingSampler.cancel(false);
        }
        if (positionSampler != null) {
            positionSampler.cancel(false);
        }
        if (io != null) {
            // Lets queued saves finish before the files close below.
            io.shutdown();
            try {
                io.awaitTermination(5, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        if (samples != null) {
            samples.close();
        }
        if (housekeeping != null) {
            housekeeping.cancel(false);
        }
        if (logTrim != null) {
            logTrim.cancel(false);
        }
        if (configWatch != null) {
            configWatch.cancel(false);
        }
        if (web != null) {
            web.stop();
        }
        if (logTap != null) {
            logTap.uninstall();
        }
        HyconApi.clear();
        if (ties != null) {
            ties.saveIfChanged();
        }
        if (geo != null) {
            geo.saveIfChanged();
        }
        if (geoRefresh != null) {
            geoRefresh.cancel(false);
        }
        if (positions != null) {
            positions.saveIfChanged();
        }
        if (activity != null) {
            activity.save(java.util.Set.of());
        }
        if (known != null) {
            known.leaveAll();
            known.saveIfChanged();
        }
        if (audit != null) {
            audit.close();
        }
        if (records != null) {
            records.close();
        }
        if (killLog != null) {
            killLog.close();
        }
        if (chatLog != null) {
            chatLog.close();
        }
    }

    private static java.util.Set<java.util.UUID> onlineIds() {
        java.util.Set<java.util.UUID> ids = new java.util.HashSet<>();
        for (com.hypixel.hytale.server.core.universe.PlayerRef p : Universe.get().getPlayers()) {
            ids.add(p.getUuid());
        }
        return ids;
    }

    /** The player's IP address, or null (only ever hashed, see Ties). */
    private static java.net.InetAddress address(com.hypixel.hytale.server.core.universe.PlayerRef p) {
        try {
            if (p.getPacketHandler().getChannel().remoteAddress() instanceof java.net.InetSocketAddress a) {
                return a.getAddress();
            }
        } catch (RuntimeException ignored) {
            // no connection details; the co-join tie still counts
        }
        return null;
    }

    public String status() {
        Callers.requireHycon();
        return web == null ? "Hycon panel is not running (see hycon.json and the server log)." : "Hycon panel: " + address();
    }

    /** Writes a debug dump off-thread ({@code /hycon debug}); {@code done} gets the file path or the reason. */
    public void debugDump(java.util.function.Consumer<String> done) {
        Callers.requireHycon();
        DebugDump.run(getDataDirectory(), String.valueOf(getManifest().getVersion()), this::debugState, getLogger(), done);
    }

    /** Hycon's own state for the dump. Reads only references and counters; runs on the dump thread. */
    private String debugState() {
        StringBuilder out = new StringBuilder();
        out.append(status()).append('\n');
        out.append("Panel sessions: ").append(sessions == null ? "-" : sessions.count()).append('\n');
        out.append("Log tap latest seq: ").append(logTap == null ? "-" : logTap.latest()).append('\n');
        out.append("Ban sharing server: ").append(shareServer == null ? "off" : "on")
                .append(", ban sync: ").append(banSync == null ? "off" : "on").append('\n');
        out.append("IO executor: ").append(io == null ? "-" : io.isShutdown() ? "shut down" : "running").append('\n');
        task(out, "sampler", sampler);
        task(out, "pingSampler", pingSampler);
        task(out, "positionSampler", positionSampler);
        task(out, "housekeeping", housekeeping);
        task(out, "configWatch", configWatch);
        task(out, "geoRefresh", geoRefresh);
        out.append(perf == null ? "Profiler: off in hycon.json\n" : perf.debugSummary());
        out.append("AccountPlugins: ").append(liveConfig == null ? "-" : liveConfig.get().accountPlugins()).append('\n');
        out.append("Plugins refused account changes: ").append(pluginAccounts == null ? "-" : pluginAccounts.refused()).append('\n');
        out.append("Registered ids by plugin: ").append(HyconApi.owners()).append('\n');
        String[] services = {"admins", "audit", "known", "records", "samples", "sharing", "pingLog", "staffWatch",
                "killLog", "chatLog", "activity", "positions", "reports", "bugs", "ties", "geo", "updates"};
        Object[] values = {admins, audit, known, records, samples, sharing, pingLog, staffWatch,
                killLog, chatLog, activity, positions, reports, bugs, ties, geo, updates};
        StringBuilder missing = new StringBuilder();
        for (int k = 0; k < services.length; k++) {
            if (values[k] == null) {
                missing.append(' ').append(services[k]);
            }
        }
        out.append("Services not started:").append(missing.length() == 0 ? " none" : missing).append('\n');
        return out.toString();
    }

    private static void task(StringBuilder out, String name, ScheduledFuture<?> f) {
        out.append("Task ").append(name).append(": ")
                .append(f == null ? "not scheduled" : f.isCancelled() ? "cancelled" : f.isDone() ? "STOPPED (threw?)" : "scheduled")
                .append('\n');
    }

    /** A scheduled restart: through AMP when it's set up (AMP starts the server again), else a clean stop for the host to restart. */
    private void restartServer(com.hycon.game.AmpClient amp) {
        if (amp.configured()) {
            String err = amp.run("Restart");
            if (err == null) {
                return;
            }
            getLogger().at(Level.WARNING).log("Hycon: AMP restart failed (%s); stopping the server instead", err);
        }
        HytaleServer.get().getTaskScheduler().schedule(() -> HytaleServer.get().shutdownServer(), 1, java.util.concurrent.TimeUnit.SECONDS);
    }

    /** Only Hycon's own console command may call this: a plugin that could would take over any account. */
    public Path resetPasswordToFile(String name) throws IOException {
        Callers.requireHycon();
        if (web == null) {
            // Accounts may not have been read; saving now could overwrite admins.json with an empty list.
            throw new IOException("the panel is not running");
        }
        Path file = admins.resetToFile(name);
        if (sessions != null) {
            sessions.removeAdmin(name);
        }
        audit.record("Console", "-", "account.reset", name, "via /hycon resetpassword", true);
        return file;
    }

    private String address() {
        String host = config.bindAddress().equals("0.0.0.0") ? "127.0.0.1" : config.bindAddress();
        return "http://" + (host.contains(":") ? "[" + host + "]" : host) + ":" + config.port() + "/";
    }
}
