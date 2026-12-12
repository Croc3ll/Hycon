package com.hycon.web;

import com.hycon.api.HyconApi;
import com.hycon.audit.AuditLog;
import com.hycon.auth.AdminStore;
import com.hycon.auth.Level;
import com.hycon.auth.LoginLimiter;
import com.hycon.auth.Passwords;
import com.hycon.auth.QrCode;
import com.hycon.auth.Sessions;
import com.hycon.auth.Totp;

import java.io.IOException;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/** Login, logout, own password, and the OWNER-only account management. */
public final class AuthRoutes {

    private final WebServer web;
    private final AdminStore admins;
    private final Sessions sessions;
    private final LoginLimiter limiter;
    private final AuditLog audit;
    /** Setups started but never confirmed that are kept at most. */
    private static final int MAX_PENDING = 500;
    /** A secret being set up, by session id, until the first code from the app confirms it. */
    private final Map<String, String> pendingTotp = new ConcurrentHashMap<>();
    /** The last code step each account used, so one code can't log in twice. */
    private final Map<String, Long> usedStep = new ConcurrentHashMap<>();

    public AuthRoutes(WebServer web, AdminStore admins, Sessions sessions, LoginLimiter limiter, AuditLog audit) {
        this.web = web;
        this.admins = admins;
        this.sessions = sessions;
        this.limiter = limiter;
        this.audit = audit;
    }

    public void register() {
        web.always("GET", "/api/session", null, this::session);
        web.always("POST", "/api/login", null, this::login);
        web.always("POST", "/api/logout", null, this::logout);
        web.always("POST", "/api/password", Level.VIEWER, this::password);
        web.get("/api/accounts", Level.OWNER, this::accounts);
        web.post("/api/accounts/create", Level.OWNER, this::create);
        web.post("/api/accounts/level", Level.OWNER, this::level);
        web.post("/api/accounts/reset", Level.OWNER, this::reset);
        web.post("/api/accounts/delete", Level.OWNER, this::delete);
        web.post("/api/accounts/lock", Level.OWNER, this::lock);
        web.post("/api/accounts/2fa-reset", Level.OWNER, this::resetTwoFactor);
        web.post("/api/2fa/start", Level.VIEWER, this::startTwoFactor);
        web.post("/api/2fa/enable", Level.VIEWER, this::enableTwoFactor);
        web.post("/api/2fa/disable", Level.VIEWER, this::disableTwoFactor);
    }

    private void session(Req r) throws IOException {
        Json j = new Json().beginObject().field("csrf", r.session.csrf).field("loggedIn", r.admin != null);
        if (r.admin == null && admins.setupPending()) {
            // First start: the login page tells the person at the server what to type.
            j.field("setupName", AdminStore.DEFAULT_NAME).field("setupPassword", AdminStore.DEFAULT_PASSWORD);
        }
        if (r.admin != null) {
            j.field("name", r.admin.name()).field("level", r.admin.level().name()).field("rank", r.admin.level().rank)
                    .field("mustChange", r.admin.mustChange()).field("twoFactor", r.admin.totp() != null);
        }
        r.ok(j.endObject());
    }

    private void login(Req r) throws IOException {
        // Spaces around the name come from copy-paste or autofill; names never contain them.
        String name = r.str("name") == null ? null : r.str("name").strip();
        String pw = r.str("password");
        if (name == null || pw == null || name.length() > 64 || pw.length() > 256) {
            r.error(400, "Name and password needed");
            return;
        }
        long wait = limiter.retryAfter(r.ip, name);
        if (wait > 0) {
            audit.record(name, r.ip, "login", null, "refused: too many attempts", false);
            r.ex.getResponseHeaders().set("Retry-After", String.valueOf(wait / 1000 + 1));
            r.error(429, "Too many failed logins. Try again in " + (wait / 60_000 + 1) + " min.");
            return;
        }
        AdminStore.Admin a = admins.get(name);
        if (!Passwords.verify(pw, a == null ? null : a.hash())) {
            limiter.fail(r.ip, name);
            audit.record(name, r.ip, "login", null, "wrong name or password", false);
            r.error(401, "Wrong name or password");
            return;
        }
        if (a.locked()) {
            // Checked after the password, so a wrong guess can't tell whether an account is locked.
            audit.record(a.name(), r.ip, "login", null, "account locked", false);
            r.error(403, "This account is locked. Ask an owner to unlock it.");
            return;
        }
        if (a.defaultPassword() && !r.local) {
            // The default password is published, so it only works from the server machine itself.
            audit.record(a.name(), r.ip, "login", null, "default password used from another machine", false);
            r.error(403, "Log in from the server machine itself until the default password is changed");
            return;
        }
        if (a.totp() != null) {
            String code = r.str("code");
            if (code == null || code.isBlank()) {
                // The password was right: the page now asks for the code and sends both again.
                r.ok(new Json().beginObject().field("ok", false).field("need2fa", true).endObject());
                return;
            }
            if (!codeOk(a, code)) {
                limiter.fail(r.ip, name);
                audit.record(a.name(), r.ip, "login", null, "wrong two-factor code", false);
                r.error(401, "Wrong code. Use the newest one from your app.");
                return;
            }
        }
        limiter.succeeded(r.ip, a.name());
        // New session id at login, so an id an attacker planted or saw beforehand is useless.
        sessions.remove(r.session);
        web.issueCookie(r, sessions.create(a.name(), r.ip));
        boolean remember = "1".equals(r.str("remember"));
        if (remember) {
            sessions.forget(web.rememberCookie(r)); // replaces any older one on this browser
            web.setRememberCookie(r, sessions.remember(a.name()));
        }
        audit.record(a.name(), r.ip, "login", null, remember ? "remember me on this browser (30 days)" : null, true);
        r.ok(new Json().beginObject().field("ok", true).field("csrf", r.session.csrf).endObject());
    }

    private void logout(Req r) throws IOException {
        if (r.admin != null) {
            audit.record(r.admin.name(), r.ip, "logout", null, null, true);
        }
        sessions.remove(r.session);
        sessions.forget(web.rememberCookie(r)); // logging out also stops this browser logging in by itself
        web.setRememberCookie(r, null);
        r.ok(new Json().beginObject().field("ok", true).endObject());
    }

    private void password(Req r) throws IOException {
        String current = r.str("current");
        String next = r.str("password");
        if (current == null || !Passwords.verify(current, r.admin.hash())) {
            audit.record(r.who(), r.ip, "password", r.who(), "wrong current password", false);
            r.error(403, "Current password is wrong");
            return;
        }
        String problem = weak(next, r.admin.name());
        if (problem != null) {
            r.error(400, problem);
            return;
        }
        if (next.equals(current)) {
            r.error(400, "Choose a password different from the current one");
            return;
        }
        admins.setPassword(r.admin.name(), next);
        // Log out every other browser of this account; keep this one with a fresh session.
        sessions.removeAdmin(r.admin.name());
        web.issueCookie(r, sessions.create(r.admin.name(), r.ip));
        audit.record(r.who(), r.ip, "password", r.who(), "changed", true);
        r.ok(new Json().beginObject().field("ok", true).field("csrf", r.session.csrf).endObject());
    }

    private void accounts(Req r) throws IOException {
        Json j = new Json().beginObject().name("accounts").beginArray();
        for (AdminStore.Admin a : admins.all()) {
            j.beginObject().field("name", a.name()).field("level", a.level().name()).field("mustChange", a.mustChange())
                    .field("twoFactor", a.totp() != null).field("locked", a.locked()).endObject();
        }
        r.ok(j.endArray().endObject());
    }

    private void create(Req r) throws IOException {
        String name = r.str("name");
        Level level = Level.parse(r.str("level"));
        if (level == null) {
            r.error(400, "Pick a level");
            return;
        }
        try {
            String pw = admins.create(name, level);
            audit.record(r.who(), r.ip, "account.create", name, level.name(), true);
            // Shown once to the OWNER, who passes it on; it must be changed at first login.
            r.ok(new Json().beginObject().field("ok", true).field("password", pw).endObject());
        } catch (IllegalArgumentException e) {
            r.error(400, e.getMessage());
        }
    }

    private void level(Req r) throws IOException {
        String name = r.str("name");
        Level level = Level.parse(r.str("level"));
        if (level == null) {
            r.error(400, "Pick a level");
            return;
        }
        try {
            admins.setLevel(name, level);
            sessions.removeAdmin(name); // their open pages were built for the old level
            audit.record(r.who(), r.ip, "account.level", name, level.name(), true);
            HyconApi.accountChanged(name, level.rank, admins.get(name).locked(), r.who());
            r.ok(new Json().beginObject().field("ok", true).endObject());
        } catch (IllegalArgumentException e) {
            r.error(400, e.getMessage());
        }
    }

    private void reset(Req r) throws IOException {
        String name = r.str("name");
        try {
            String pw = admins.resetPassword(name);
            sessions.removeAdmin(name);
            audit.record(r.who(), r.ip, "account.reset", name, null, true);
            r.ok(new Json().beginObject().field("ok", true).field("password", pw).endObject());
        } catch (IllegalArgumentException e) {
            r.error(400, e.getMessage());
        }
    }

    private void delete(Req r) throws IOException {
        String name = r.str("name");
        try {
            admins.delete(name);
            sessions.removeAdmin(name);
            audit.record(r.who(), r.ip, "account.delete", name, null, true);
            HyconApi.accountChanged(name, 0, false, r.who());
            r.ok(new Json().beginObject().field("ok", true).endObject());
        } catch (IllegalArgumentException e) {
            r.error(400, e.getMessage());
        }
    }

    /** Locks or unlocks an account: a locked one stays, with its level, but can't log in. */
    private void lock(Req r) throws IOException {
        String name = r.str("name");
        boolean locked = "1".equals(r.str("locked")) || "true".equals(r.str("locked"));
        try {
            admins.setLocked(name, locked);
            if (locked) sessions.removeAdmin(name);
            audit.record(r.who(), r.ip, "account.lock", name, locked ? "locked" : "unlocked", true);
            HyconApi.accountChanged(name, admins.get(name).level().rank, locked, r.who());
            r.ok(new Json().beginObject().field("ok", true).endObject());
        } catch (IllegalArgumentException e) {
            r.error(400, e.getMessage());
        }
    }

    /** True when the code is the account's current one and hasn't been used yet. */
    private boolean codeOk(AdminStore.Admin a, String code) {
        String key = a.name().toLowerCase(Locale.ROOT);
        long step = Totp.verify(a.totp(), code, usedStep.getOrDefault(key, -1L));
        if (step < 0) {
            return false;
        }
        usedStep.put(key, step);
        return true;
    }

    /** A fresh secret for this browser to show; it only takes effect once a code from the app confirms it. */
    private void startTwoFactor(Req r) throws IOException {
        if (r.admin.totp() != null) {
            r.error(400, "Two-factor is already on");
            return;
        }
        if (pendingTotp.size() > MAX_PENDING) {
            pendingTotp.clear(); // abandoned setups; anyone mid-setup just starts again
        }
        String secret = Totp.newSecret();
        pendingTotp.put(r.session.id, secret);
        String uri = Totp.uri(r.admin.name(), secret);
        r.ok(new Json().beginObject().field("secret", secret).field("uri", uri).field("qr", QrCode.svgDataUri(uri)).endObject());
    }

    private void enableTwoFactor(Req r) throws IOException {
        String secret = pendingTotp.get(r.session.id);
        if (secret == null) {
            r.error(400, "Start the setup again");
            return;
        }
        if (!Passwords.verify(r.str("password") == null ? "" : r.str("password"), r.admin.hash())) {
            audit.record(r.who(), r.ip, "2fa.enable", r.who(), "wrong password", false);
            r.error(403, "Your password is wrong");
            return;
        }
        long step = Totp.verify(secret, r.str("code"), -1);
        if (step < 0) {
            r.error(400, "That code doesn't match. Check the phone's clock and type the newest code.");
            return;
        }
        pendingTotp.remove(r.session.id);
        admins.setTotp(r.admin.name(), secret);
        usedStep.put(r.admin.name().toLowerCase(Locale.ROOT), step);
        // Every other browser and saved login has to log in again, now with a code.
        sessions.removeAdmin(r.admin.name());
        web.issueCookie(r, sessions.create(r.admin.name(), r.ip));
        audit.record(r.who(), r.ip, "2fa.enable", r.who(), null, true);
        r.ok(new Json().beginObject().field("ok", true).field("csrf", r.session.csrf).field("message", "Two-factor login is on").endObject());
    }

    private void disableTwoFactor(Req r) throws IOException {
        if (r.admin.totp() == null) {
            r.error(400, "Two-factor is already off");
            return;
        }
        if (!Passwords.verify(r.str("password") == null ? "" : r.str("password"), r.admin.hash()) || !codeOk(r.admin, r.str("code"))) {
            audit.record(r.who(), r.ip, "2fa.disable", r.who(), "wrong password or code", false);
            r.error(403, "Wrong password or code");
            return;
        }
        admins.setTotp(r.admin.name(), null);
        audit.record(r.who(), r.ip, "2fa.disable", r.who(), null, true);
        r.ok(new Json().beginObject().field("ok", true).field("message", "Two-factor login is off").endObject());
    }

    /** For staff who lost their phone: the owner turns their two-factor off, and they set it up again. */
    private void resetTwoFactor(Req r) throws IOException {
        String name = r.str("name");
        AdminStore.Admin a = admins.get(name);
        if (a == null || a.totp() == null) {
            r.error(400, a == null ? "No such account" : "That account has no two-factor");
            return;
        }
        admins.setTotp(a.name(), null);
        sessions.removeAdmin(a.name());
        audit.record(r.who(), r.ip, "2fa.reset", a.name(), null, true);
        r.ok(new Json().beginObject().field("ok", true).field("message", "Two-factor removed for " + a.name()).endObject());
    }

    /** Null when acceptable, else what's wrong. Length matters far more than character rules. */
    private static String weak(String pw, String name) {
        if (pw == null || pw.length() < Passwords.MIN_LENGTH) {
            return "Use at least " + Passwords.MIN_LENGTH + " characters";
        }
        if (pw.length() > 256) {
            return "That password is too long";
        }
        if (pw.equalsIgnoreCase(AdminStore.DEFAULT_PASSWORD) || pw.toLowerCase().contains(name.toLowerCase())) {
            return "The password must not contain the account name";
        }
        return null;
    }
}
