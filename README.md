<p align="center"><img src="docs/promo/logo/hycon-emblem-256.png" width="128" alt="Hycon logo"></p>

# Hycon

🌐 **English** · [Deutsch](README.de.md) · [Español](README.es.md) · [Français](README.fr.md) · [Italiano](README.it.md) · [Nederlands](README.nl.md) · [Polski](README.pl.md) · [Português](README.pt.md) · [Русский](README.ru.md) · [Türkçe](README.tr.md)

[![Join the Discord](https://img.shields.io/badge/Discord-Crocell's%20Workshop-5865F2?logo=discord&logoColor=white)](https://discord.gg/maZTJbSs2h)

![Hycon: run your server from anywhere](docs/promo/hycon-banner.png)

A web admin panel (RCON-style) for Hytale servers, running as a server plugin. Open it in a browser
on the same machine: see who's online, kick, ban and unban (temporary or permanent, with a reason),
run console commands, watch the live log, and view dashboards other plugins add. It works on a phone too.

**Try it first: [live demo](https://demo.crocellsworkshop.dev)** with made-up players (nothing there changes anything).

**Rented server?** Put the panel on your own domain (`https://panel.yourdomain.com`) and open it from
any browser: [docs/WEB-PANEL.md](docs/WEB-PANEL.md).

**Full setup and usage guide: [docs/GUIDE.md](docs/GUIDE.md)** (install, first login, every tab,
staff accounts, all settings, remote access over HTTPS, troubleshooting).


## Screenshots

| | |
|---|---|
| ![Analytics](docs/promo/hycon-analytics.png) | ![Player globe](docs/promo/hycon-globe.png) |
| ![Player profiles](docs/promo/hycon-profile.png) | ![Live console](docs/promo/hycon-console.png) |
| ![Moderation](docs/promo/hycon-players.png) | ![Performance](docs/promo/hycon-performance.png) |
| ![On your phone](docs/promo/hycon-phone.png) | |

These are made with demo data by `py tools/promo/make_promo.py` (no real players).

## Features

- **Players**: who's online and where, plus a searchable directory of everyone who has ever joined
  (online or offline, first and last seen).
- **Moderation**: warn, mute, kick, ban (temporary or permanent, with a reason), unmute and unban, all from one
  **Punish** dialog. Each player has a **record** of warnings, mutes, kicks, bans and staff notes on their profile.
- **Punishment presets**: ready-made punishments per offence that get harsher for repeat offenders
  ("Spam: warn, mute 30m, mute 1d, ban 1d"); Hycon picks the player's next step.
- **Scheduled restarts and announcements**: daily restarts with a countdown in chat (through AMP when it's set up),
  a one-off "restart in 10 minutes", and announcements that repeat on their own timer.
- **Two-factor login** with any authenticator app, and a **Security** checklist that says in plain words what to
  fix in your setup.
- **Player profiles**: playtime, sessions, minutes online per day and by hour, PvP kills and deaths,
  moderation record, and any sections other plugins add.
- **Risk score**: every profile gets a 0-100 score (Low / Medium / High / Very high) built from warnings,
  kicks, bans, open and closed reports, other accounts sharing their connection (and whether those are
  banned), and new accounts, plus reasons plugins add. Each point is listed with its reason, so it's a
  pointer for staff, not a black box. Warnings, kicks, bans and closed reports fade (full points for 30 days,
  half until 90, then none), and moderators can **Clear risk** on a profile for false flags: everything
  before that stops counting, but stays in the history.
- **Reports and alts**: player reports to work through, and accounts linked by connection or by often
  joining together.
- **Bug reports**: players send them in game with `/bug`; staff read and close them in the panel.
- **Chat history**: a Chat tab with every line players said (search, 14 days), and each player's chat on their profile.
- **Console**: the live server log, and console commands for admins (with a blocked-commands list).
- **Analytics**: player counts, ping, activity and other charts, plus dashboards from other plugins.
- **Performance profiler**: always on and light (well under 1%). Shows which plugins use the most
  server time, every lag spike with its cause, the slowest ECS systems, plugins that block the world
  on files or a database, and whether a plugin got slower after an update. `/lag` in game, alerts to staff
  and Discord.
- **Player globe**: a spinning 3D globe on Analytics with a dot for every player (coloured by ping) and
  a per-country table; each profile shows that player's rough location, distance to the server, and a
  warning when their ping is too low for the distance (likely a VPN). Click a dot to open the profile.
- **Web panel on your own domain**: open it from anywhere over HTTPS, even when you rent the server
  and can't reach its machine (Cloudflare Tunnel or a small VPS in front). See [docs/WEB-PANEL.md](docs/WEB-PANEL.md).
- **Ban sharing** between servers (below) and a full **audit log** of staff actions.
- **Remember me**: tick it at login and the browser logs you in by itself for 30 days, even across
  server restarts. Logging out, a password change or losing the account ends it.
- **Stays current**: open pages refresh their data by themselves and reload when Hycon is updated.

## Install

Put `Hycon-x.y.z.jar` in the server's `mods` folder and start the server. Hycon creates
`hycon.json` (commented settings) and the default account:

| Account | Password |
|---------|----------|
| `root`  | `hycon`  |

Open `http://127.0.0.1:8096/` **on the server machine**, log in with those, and choose a new
password; the panel allows nothing else until you do. Until it's changed, the default password
only works from the server machine itself. Then add accounts for your staff in the **Accounts** tab.

Rented server without access to the machine? [docs/WEB-PANEL.md](docs/WEB-PANEL.md) shows how to put
the panel on your own domain with HTTPS.

Locked out? In the server console: `/hycon resetpassword <name>` writes a new password to
`FIRST-LOGIN.txt` (and creates the account as OWNER if it doesn't exist).

## Updates

Hycon checks GitHub for a newer release at start and every 6 hours. When one is out it logs a warning in the console, and admins (operators, or anyone with `hycon.updates.notify`) get a chat line with the release link when they join.

## Ban sharing

Owners can share ban lists between servers running Hycon (for example a network-wide ban list).
Each server makes a share code for the others; following a code imports that server's bans every
2 minutes and lifts them when they're lifted there. Bans made locally are never touched, the panel
stays private, and codes are never sent over the network (requests are signed). See
[docs/GUIDE.md](docs/GUIDE.md#4b-sharing-bans-between-servers).

## Account levels

| Level     | Can                                                            |
|-----------|----------------------------------------------------------------|
| VIEWER    | see players, bans, plugin dashboards                           |
| MODERATOR | + warn, mute, kick, ban, unban, read the live console          |
| ADMIN     | + console commands, restart schedule, read audit log           |
| OWNER     | + accounts, presets, security checklist, download log files    |

## Security

The panel can ban players and run commands, so:

- It listens on **127.0.0.1 only** by default. To reach it from elsewhere, put an HTTPS reverse
  proxy in front, set `SecureCookie`, `AllowedHosts` and (only behind your own proxy) `TrustProxy`.
  If that proxy reaches Hycon from a public IP (a VPS in front of your game server), also add its IP to
  `TrustedProxies`. A proxy on the same machine, a private network or Cloudflare Tunnel needs nothing more.
- Passwords are stored as PBKDF2-SHA256 hashes (600,000 rounds) in `admins.json`.
- Sessions use an HttpOnly, SameSite=Strict cookie; they expire when idle and after a maximum time.
  Logging in, and changing a password, issue a new session id.
- "Remember me" uses a random token in its own HttpOnly cookie; the server keeps only its SHA-256
  hash (`remember.txt`), so a copy of that file can't be used to log in.
- Every POST (login included) needs the session's CSRF token, JSON content and a same-origin
  `Origin`. Unknown `Host` headers are refused (DNS rebinding).
- Failed logins are limited per address and per account name (`LoginAttempts` per `LoginWindowMinutes`). An address
  that logged into an account before isn't locked out by failures from elsewhere.
- Two-factor login (time-based codes, RFC 6238) for every account; one code can't be used twice.
- A strict Content-Security-Policy; all text is put on the page as text, never as HTML.
- Every login, failed login, kick, ban, unban, command and account change goes to `audit.log`
  (append-only, one JSON object per line).
- `BlockedCommands` in `hycon.json` lists commands the panel refuses even for ADMIN.
- Hycon's API refuses other plugins for its own parts (swapping out the account store, wiping tabs, the debug dump),
  and a tab or profile section belongs to the plugin that added it.
- `AccountPlugins` in `hycon.json` lists the plugins allowed to change panel accounts, by the exact `Group:Name` the
  server log shows, e.g. `["PrisonCore:PrisonCore"]` for PrisonCore's staff sync. Others are refused, and owner
  accounts are never changed.
- This is not a sandbox. Plugins run inside your server, so a plugin made to do harm can still get around it (it can
  run console commands such as `/hycon resetpassword`, or read Hycon's files). Install only plugins you trust.

Bans use Hytale's own ban list (`bans.json`, same as `/ban`), so the server enforces them and
temporary bans expire by themselves. "Banned by" shows `Hycon:<account>`.

## For plugin developers: adding a dashboard

```java
public final class MyPanel implements HyconPanel {
    public String id() { return "myplugin"; }
    public String title() { return "My plugin"; }
    public void render(PanelData out) {
        out.stat("Things", "42");
        out.series("Things over time", "count").point(System.currentTimeMillis(), 42);
        out.table("Top", "Player", "Score").row("Alice", 10);
    }
}
// start():    HyconApi.register(new MyPanel());
// shutdown(): HyconApi.unregister("myplugin");
```

Beyond tabs, the API (`HyconApi.API_VERSION`, currently 17) lets a plugin:

- add a **section to every player profile** (`registerProfileSection`, version 3);
- put **forms and row buttons** on its tab and handle them in `action(...)`, with the viewer's
  account level (version 4);
- write **warnings and notes to a player's record** (`HyconApi.record`, version 5);
- add **reasons to the risk score** (`registerRiskSource`, version 6), leaving out anything from before
  `HyconApi.riskClearedAt(player)` (version 15);
- show **replays** of how players moved, with the world's blocks (versions 7 to 10, 12 and 14), and **ask admins a
  question** as a card or popup (version 11);
- see a player's **linked accounts** (`linkedAccounts`, version 13) and give its tab an **icon** (version 16);
- read **panel accounts** and hear changes to them (`accountLevel`, `addAccountListener`, version 17), and change
  them (`setAccountLevel`, `setAccountLocked`) once the owner adds it to `AccountPlugins`. From Hycon 0.2.4 (still
  version 17), false can also mean the owner hasn't allowed it yet.

Ids are first come, first served: another plugin can't replace or remove your tab, section or risk source
(its `register` is ignored, with a warning in the server log), so pick ids of your own (`myplugin-stats`).

Read `API_VERSION` at run time (reflectively, since the constant is compiled in) before using newer calls.

List `Hycon:Hycon` as an optional dependency and keep Hycon imports in one class you only use when
Hycon is installed. See [docs/ADDING-A-PANEL.md](docs/ADDING-A-PANEL.md) for a full example.

## Develop

`gradlew runServer` builds the plugin and starts a local server in `run/`.

To test inside another server too, add `hyconTestMods=<that server>/mods` to your own
`~/.gradle/gradle.properties`; every `gradlew build` then copies the jar there (stop that server first,
Windows locks the jar while it runs).

## License

Free to run on any server you own or operate, including paid ones. Selling it, re-uploading it or passing it off as
your own is not allowed. See [LICENSE](LICENSE).
