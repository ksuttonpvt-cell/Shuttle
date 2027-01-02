// SQLite storage using Node's built-in driver (Node 22.13+).
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout = 8000; -- with one copy of the site per core, wait for another copy's write instead of failing
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA secure_delete = ON; -- wiped customer info is overwritten on disk, not just marked free

    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      name          TEXT NOT NULL,
      email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
      phone         TEXT,
      role          TEXT NOT NULL CHECK (role IN ('admin','advisor','driver')),
      password_hash TEXT NOT NULL,
      active        INTEGER NOT NULL DEFAULT 1,
      on_duty       INTEGER NOT NULL DEFAULT 0,
      vehicle_id    INTEGER REFERENCES vehicles(id) ON DELETE SET NULL,
      last_lat      REAL,
      last_lng      REAL,
      last_loc_at   TEXT,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token      TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vehicles (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      make_model TEXT,
      year       INTEGER,
      color      TEXT,
      plate      TEXT,
      vin        TEXT,
      seats      INTEGER NOT NULL DEFAULT 7,
      mileage    INTEGER,
      status     TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','maintenance','retired')),
      notes      TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS rides (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      type             TEXT NOT NULL CHECK (type IN ('pickup','dropoff')),
      customer_name    TEXT NOT NULL,
      customer_phone   TEXT,
      customer_email   TEXT,
      address          TEXT NOT NULL,
      lat              REAL,
      lng              REAL,
      scheduled_at     TEXT NOT NULL,
      priority         TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal','urgent')),
      passengers       INTEGER NOT NULL DEFAULT 1,
      ro_number        TEXT,
      customer_vehicle TEXT,
      notes            TEXT,
      status           TEXT NOT NULL DEFAULT 'requested'
                       CHECK (status IN ('requested','assigned','en_route','onboard','completed','cancelled')),
      source           TEXT NOT NULL DEFAULT 'advisor',
      advisor_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
      driver_id        INTEGER REFERENCES users(id) ON DELETE SET NULL,
      vehicle_id       INTEGER REFERENCES vehicles(id) ON DELETE SET NULL,
      track_token      TEXT NOT NULL UNIQUE,
      created_at       TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at     TEXT
    );
    CREATE INDEX IF NOT EXISTS rides_status ON rides(status);

    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  // Add columns introduced after the first release (safe to run every start).
  const addColumn = (table, column, type) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  addColumn('rides', 'cancel_reason', 'TEXT');
  // Two-step sign-in (src/areas/sign-in/twostep.js): the authenticator secret, the last code step used
  // (a code works once), and a secret waiting for its first code while it's being set up.
  addColumn('users', 'totp_secret', 'TEXT');
  addColumn('users', 'totp_last', 'INTEGER');
  addColumn('users', 'totp_since', 'TEXT');
  addColumn('users', 'totp_pending', 'TEXT');
  addColumn('users', 'totp_pending_at', 'TEXT');
  addColumn('rides', 'cancelled_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  addColumn('rides', 'cancelled_at', 'TEXT');
  addColumn('rides', 'en_route_at', 'TEXT');   // when the driver started heading out
  addColumn('rides', 'onboard_at', 'TEXT');    // when the customer got in
  addColumn('rides', 'return_of', 'INTEGER');  // a drop off booked from this pick up ("Customer ready")
  addColumn('rides', 'no_return', 'INTEGER NOT NULL DEFAULT 0'); // pick up whose customer doesn't need a ride back
  addColumn('rides', 'cleared_at', 'TEXT');    // when the customer's details were wiped overnight
  // RO numbers: only when a manager turns them on (Settings → Rides). Cleared with the customer's details.
  addColumn('rides', 'urgent_reason', 'TEXT'); // why an advisor made the ride urgent
  addColumn('rides', 'city', 'TEXT');          // for reports; kept after the nightly customer-info clear
  addColumn('rides', 'est_miles', 'REAL');     // estimated round trip dealership <-> customer
  addColumn('vehicles', 'fuel', 'TEXT');                         // gas, hybrid, plugin, electric
  addColumn('vehicles', 'use', "TEXT NOT NULL DEFAULT 'shuttle'"); // shuttle, or loaner (not for the shuttle)
  addColumn('vehicles', 'fleet_id', 'TEXT');                     // ID from the dealership's vehicle list
  addColumn('vehicles', 'fleet_status', 'TEXT');                 // status on that list (Loaned, Body Shop, ...)
  // Indexes for the busiest lookups (ride lists, "ride back booked?", a driver's rides, sign-ins).
  db.exec(`
    CREATE INDEX IF NOT EXISTS rides_return_of ON rides(return_of);
    CREATE INDEX IF NOT EXISTS rides_scheduled ON rides(scheduled_at);
    CREATE INDEX IF NOT EXISTS rides_driver_status ON rides(driver_id, status);
    CREATE INDEX IF NOT EXISTS rides_advisor ON rides(advisor_id);
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS users_role_duty ON users(role, on_duty);
  `);
  addColumn('users', 'super_admin', 'INTEGER NOT NULL DEFAULT 0'); // the business's top manager: can change everything in it
  addColumn('users', 'owner', 'INTEGER NOT NULL DEFAULT 0'); // owns the whole Turas Lúbtha PC: Server page, businesses, web address
  addColumn('users', 'support', 'INTEGER NOT NULL DEFAULT 0'); // the owner's hidden "Turas Lúbtha support" login in a hosted business
  addColumn('users', 'last_heading', 'REAL');  // direction of travel, degrees (from the phone's GPS)
  addColumn('users', 'last_speed', 'REAL');    // metres per second
  addColumn('users', 'route_json', 'TEXT');    // the driver's planned route (stops in order + path)
  addColumn('users', 'reset_requested_at', 'TEXT'); // set when someone taps "Forgot password?"
  db.exec(`
    CREATE TABLE IF NOT EXISTS spectate_links ( -- read-only live map links admins share; they run out
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      driver_id  INTEGER REFERENCES users(id) ON DELETE CASCADE, -- NULL = every driver on shift
      label      TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      views      INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS perf (          -- page load times from real devices (no names, links or IPs); kept 14 days
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, page TEXT, role TEXT, device TEXT, net TEXT, proto TEXT, nav TEXT,
      dns INTEGER, connect INTEGER, tls INTEGER, wait INTEGER, download INTEGER, build INTEGER, ready INTEGER,
      data INTEGER, tiles INTEGER, tiles_n INTEGER
    );
    CREATE INDEX IF NOT EXISTS perf_at ON perf(at);
    CREATE TABLE IF NOT EXISTS feedback (      -- Help & suggestions from staff (also sent to Discord)
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
      kind       TEXT NOT NULL,
      message    TEXT NOT NULL,
      page       TEXT,
      sent       INTEGER NOT NULL DEFAULT 0,
      error      TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS driver_days (   -- miles and moving time from drivers' GPS, per day
      driver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day       TEXT NOT NULL,
      miles     REAL NOT NULL DEFAULT 0,
      moving_s  INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (driver_id, day)
    );
    CREATE TABLE IF NOT EXISTS ride_offers (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      ride_id      INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
      driver_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status       TEXT NOT NULL DEFAULT 'pending', -- pending, accepted, declined, expired
      miles        REAL,
      minutes      INTEGER,
      created_at   TEXT NOT NULL,
      expires_at   TEXT NOT NULL,
      responded_at TEXT
    );
    CREATE INDEX IF NOT EXISTS ride_offers_pending ON ride_offers(status, ride_id);
    CREATE TABLE IF NOT EXISTS password_resets (
      token_hash TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS sms_log (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      ride_id    INTEGER,
      event      TEXT,
      to_number  TEXT,
      body       TEXT,
      status     TEXT NOT NULL,
      error      TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  addColumn('users', 'last_battery', 'TEXT');
  addColumn('users', 'team', 'TEXT');
  addColumn('users', 'extra_roles', 'TEXT');
  addColumn('users', 'photo', 'TEXT');
  addColumn('users', 'removed_at', 'TEXT');  // account removed (staff wipe): can't sign in, hidden; name kept for history       // driver's photo for customers (small JPEG, data URL)
  addColumn('users', 'photo_v', 'INTEGER');  // changes when the photo does
  addColumn('rides', 'arrived_at', 'TEXT');  // driver tapped "I'm here"
  addColumn('rides', 'customer_reply', 'TEXT');    // customer's answer: coming | need5
  addColumn('rides', 'customer_reply_at', 'TEXT'); // other roles a person also has, e.g. "driver" for an advisor who drives
  addColumn('users', 'start_page', 'TEXT'); // the page they open to, for people with several roles
  addColumn('rides', 'booked_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL'); // who booked it (e.g. BDC), when not the advisor          // 'bdc': an advisor on the BDC team (their own page)  // phone battery with the last location, e.g. "15" or "15+" (charging)
  addColumn('users', 'signup_at', 'TEXT');   // asked for an account from the sign-in page; waiting for an admin
  addColumn('users', 'signup_note', 'TEXT');
  addColumn('ride_offers', 'rotation', 'INTEGER NOT NULL DEFAULT 0'); // offered on the way back to the dealership
  addColumn('ride_offers', 'extra_minutes', 'INTEGER'); // how much longer the trip back takes with this ride
  addColumn('ride_offers', 'moving', 'INTEGER NOT NULL DEFAULT 0'); // the van was moving: read aloud, longer to answer
  addColumn('ride_offers', 'busy', 'INTEGER NOT NULL DEFAULT 0'); // offered to a driver finishing a ride
  addColumn('ride_offers', 'ready', 'INTEGER NOT NULL DEFAULT 1'); // 0 while the roads are being checked, before the ding
  // Lobby kiosks: tablets where customers book their own ride (Settings → Kiosk).
  addColumn('rides', 'kiosk_name', 'TEXT'); // booked on this kiosk (its name then)
  addColumn('rides', 'checked_in_at', 'TEXT'); // the customer said "I'm here, ready" at a lobby kiosk
  addColumn('rides', 'kiosk_checkin', 'TEXT'); // the kiosk they checked in at
  // BDC call list: did the customer confirm their ride ahead?
  addColumn('rides', 'confirm', 'TEXT');        // confirmed | left_message | no_answer
  addColumn('rides', 'confirm_at', 'TEXT');
  addColumn('rides', 'confirm_by', 'INTEGER');  // who marked it (null: the customer texted YES)
  db.exec(`CREATE TABLE IF NOT EXISTS kiosks (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      token_hash  TEXT NOT NULL UNIQUE,    -- only a hash of the tablet's key is kept
      active      INTEGER NOT NULL DEFAULT 1,
      created_at  TEXT NOT NULL,
      last_seen   TEXT
    );
    CREATE TABLE IF NOT EXISTS kiosk_photos (  -- slide pictures (small JPEGs)
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      data        TEXT NOT NULL,
      created_at  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kiosk_ratings (  -- "How was your visit?" stars after booking
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      kiosk_id    INTEGER REFERENCES kiosks(id) ON DELETE SET NULL,
      ride_id     INTEGER REFERENCES rides(id) ON DELETE SET NULL,
      stars       INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
      created_at  TEXT NOT NULL
    );`);
  // Each kiosk tablet's health, from its own check-ins: battery, charging, screen on, and when
  // managers were last warned about it (gone quiet, battery low).
  addColumn('kiosks', 'battery', 'INTEGER');
  addColumn('kiosks', 'charging', 'INTEGER');
  addColumn('kiosks', 'screen', 'TEXT');        // on | off (the page is hidden or the screen slept)
  addColumn('kiosks', 'quiet_alert_at', 'TEXT');
  addColumn('kiosks', 'battery_alert_at', 'TEXT');
  // Parts runs: the parts counter's deliveries to shops (body shops, wholesale accounts, other stores).
  db.exec(`CREATE TABLE IF NOT EXISTS parts_shops (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      address     TEXT,
      lat         REAL,
      lng         REAL,
      phone       TEXT,
      contact     TEXT,
      hours       TEXT,                  -- receiving hours, as the counter writes them
      notes       TEXT,                  -- "back door, ring bell"
      run_id      INTEGER,               -- the run that usually goes there
      signature   TEXT NOT NULL DEFAULT '', -- '' = the business's setting | off | ask | require
      token       TEXT NOT NULL UNIQUE,  -- the shop's own link (/p/...)
      active      INTEGER NOT NULL DEFAULT 1,
      created_at  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS parts_runs (  -- timed runs: "10:30 North run"
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      leave_at    TEXT NOT NULL,           -- HH:MM, the business's time
      area        TEXT,
      cutoff_min  INTEGER NOT NULL DEFAULT 30,
      days        TEXT NOT NULL DEFAULT '1,2,3,4,5', -- 0 = Sunday
      active      INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS parts_run_days ( -- a run on one day: who drives it, when it left and came back
      run_id      INTEGER NOT NULL REFERENCES parts_runs(id) ON DELETE CASCADE,
      day         TEXT NOT NULL,           -- YYYY-MM-DD (business time)
      driver_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
      started_at  TEXT,
      finished_at TEXT,
      PRIMARY KEY (run_id, day)
    );
    CREATE TABLE IF NOT EXISTS parts_tickets (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      shop_id     INTEGER NOT NULL REFERENCES parts_shops(id),
      invoice     TEXT,
      boxes       INTEGER NOT NULL DEFAULT 1,
      note        TEXT,
      hot         INTEGER NOT NULL DEFAULT 0, -- hot shot: goes out on its own, now
      will_call   INTEGER NOT NULL DEFAULT 0, -- the shop picks it up at the counter
      cores       INTEGER NOT NULL DEFAULT 0, -- cores / returns to bring back from the shop
      small       INTEGER NOT NULL DEFAULT 0, -- fits in a shuttle (can go with a shuttle driver)
      status      TEXT NOT NULL DEFAULT 'pulling', -- requested|pulling|packed|loaded|out|delivered|picked_up|cancelled
      run_id      INTEGER,
      run_day     TEXT,
      driver_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
      help        TEXT,                    -- asking | taken | expired (Ask a shuttle driver)
      help_at     TEXT,
      help_passed TEXT NOT NULL DEFAULT '', -- drivers who said "Not now" (,7,9,)
      from_shop   INTEGER NOT NULL DEFAULT 0, -- the shop asked for it from their link
      delivered_at TEXT,
      received_by TEXT,
      signature   TEXT,                    -- a small picture of the signature (data: URL)
      photo_id    INTEGER,
      cores_back  INTEGER,
      fail_reason TEXT,                    -- the last time it couldn't be delivered
      created_by  INTEGER,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS parts_tickets_status ON parts_tickets(status);
    CREATE INDEX IF NOT EXISTS parts_tickets_shop ON parts_tickets(shop_id, created_at);
    CREATE TABLE IF NOT EXISTS parts_photos (  -- proof of delivery pictures (small JPEGs)
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      data        TEXT NOT NULL,
      created_at  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS parts_cores (  -- cores and returns that came back some other way ("Got cores")
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      shop_id     INTEGER NOT NULL REFERENCES parts_shops(id) ON DELETE CASCADE,
      count       INTEGER NOT NULL,
      note        TEXT,
      by_id       INTEGER,
      at          TEXT NOT NULL
    );`);
  addColumn('parts_shops', 'email', 'TEXT');   // where shop notices go (and/or the phone, by text)
  addColumn('parts_shops', 'notify', "TEXT NOT NULL DEFAULT ''"); // '' none | text | email | both
  addColumn('parts_tickets', 'out_at', 'TEXT'); // when it left with a driver (for delivery times)
  // Vehicle care: the odometer typed in (and when), service every X miles, last service.
  addColumn('vehicles', 'mileage_at', 'TEXT');
  addColumn('vehicles', 'service_every', 'INTEGER');
  addColumn('vehicles', 'serviced_miles', 'REAL');
  addColumn('vehicles', 'serviced_at', 'TEXT');
  addColumn('vehicles', 'care_warned', 'INTEGER'); // the "due at" miles managers were told about
  db.exec(`CREATE TABLE IF NOT EXISTS ride_ratings ( -- customers' stars after a ride (tracking link)
      ride_id    INTEGER PRIMARY KEY REFERENCES rides(id) ON DELETE CASCADE,
      driver_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
      stars      INTEGER NOT NULL,
      comment    TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ride_ratings_at ON ride_ratings(created_at);
    CREATE TABLE IF NOT EXISTS driver_plan (   -- the weekly shift schedule
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      driver_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day        TEXT NOT NULL,             -- YYYY-MM-DD (local)
      start      TEXT NOT NULL,             -- HH:MM
      end        TEXT NOT NULL,             -- HH:MM (earlier than start: past midnight)
      vehicle_id INTEGER REFERENCES vehicles(id) ON DELETE SET NULL,
      note       TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE (driver_id, day)
    );
    CREATE INDEX IF NOT EXISTS driver_plan_day ON driver_plan(day);
    CREATE TABLE IF NOT EXISTS vehicle_checks ( -- pre-shift checklists
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
      driver_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
      at         TEXT NOT NULL,
      items      TEXT NOT NULL,             -- [{item, ok}]
      problems   INTEGER NOT NULL DEFAULT 0,
      note       TEXT,
      odometer   INTEGER
    );
    CREATE INDEX IF NOT EXISTS vehicle_checks_at ON vehicle_checks(vehicle_id, at);`);
  db.exec(`CREATE TABLE IF NOT EXISTS time_off (   -- drivers asking for days off
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      driver_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      from_day    TEXT NOT NULL,
      to_day      TEXT NOT NULL,
      note        TEXT,
      status      TEXT NOT NULL DEFAULT 'pending', -- pending | approved | declined | cancelled
      answer      TEXT,
      decided_by  INTEGER,
      decided_at  TEXT,
      created_at  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shift_swaps (  -- "can someone take my shift?"
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      from_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day         TEXT NOT NULL,
      to_id       INTEGER REFERENCES users(id) ON DELETE CASCADE, -- asked one person (or anyone)
      taker_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
      status      TEXT NOT NULL DEFAULT 'open', -- open | taken (waiting for a manager) | approved | declined | cancelled
      note        TEXT,
      created_at  TEXT NOT NULL,
      decided_at  TEXT
    );
    CREATE TABLE IF NOT EXISTS backup_calls ( -- "we need a backup driver"
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      by_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
      note        TEXT,
      asked       TEXT NOT NULL DEFAULT '[]',   -- user ids asked
      status      TEXT NOT NULL DEFAULT 'open', -- open | filled | cancelled
      filled_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
      filled_at   TEXT,
      created_at  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS backup_answers (
      call_id     INTEGER NOT NULL REFERENCES backup_calls(id) ON DELETE CASCADE,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      answer      TEXT NOT NULL,                -- yes | no
      at          TEXT NOT NULL,
      PRIMARY KEY (call_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS incidents (    -- damage, accidents, breakdowns reported by drivers
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id  INTEGER REFERENCES vehicles(id) ON DELETE SET NULL,
      driver_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
      kind        TEXT NOT NULL,                -- damage | accident | breakdown | other
      note        TEXT,
      at          TEXT NOT NULL,
      lat         REAL,
      lng         REAL,
      cant_drive  INTEGER NOT NULL DEFAULT 0,
      status      TEXT NOT NULL DEFAULT 'open', -- open | fixed
      fixed_by    INTEGER,
      fixed_at    TEXT,
      fixed_note  TEXT
    );
    CREATE TABLE IF NOT EXISTS incident_photos (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
      data        TEXT NOT NULL,
      created_at  TEXT NOT NULL
    );`);
  // Breaks and lunches while on shift: no ride offers meanwhile; timesheets take them out.
  db.exec(`CREATE TABLE IF NOT EXISTS breaks (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      driver_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind        TEXT NOT NULL,                -- break | lunch
      started_at  TEXT NOT NULL,
      back_at     TEXT,                         -- when they said they'd be back
      ended_at    TEXT
    );
    CREATE INDEX IF NOT EXISTS breaks_driver ON breaks(driver_id, started_at);`);
  // Fuel and charging: what each van took, what it cost, the odometer then.
  db.exec(`CREATE TABLE IF NOT EXISTS fuel_log (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id  INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
      driver_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
      at          TEXT NOT NULL,
      kind        TEXT NOT NULL,                -- fuel | charge
      amount      REAL,                         -- gallons (fuel) or kWh (charge)
      cost        REAL,                         -- dollars
      odometer    INTEGER,
      note        TEXT
    );
    CREATE INDEX IF NOT EXISTS fuel_log_at ON fuel_log(vehicle_id, at);`);
  addColumn('rides', 'lang', 'TEXT');
  addColumn('rides', 'reminded_at', 'TEXT'); // the reminder text an hour before was sent
  // Sent by Uber, Lyft or a taxi instead of the shuttle (the van was full, or after hours): what it cost.
  addColumn('rides', 'rideshare', 'TEXT');        // uber | lyft | taxi | other
  addColumn('rides', 'rideshare_cost', 'REAL');
  addColumn('rides', 'rideshare_by', 'INTEGER');
  // An accident's details for the insurer: the other driver, police report, injuries, witnesses (JSON).
  addColumn('incidents', 'details', 'TEXT');
  // Photos of the customer's car when the driver picks it up or drops it off (proof of its condition).
  db.exec(`CREATE TABLE IF NOT EXISTS ride_photos (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      ride_id    INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
      driver_id  INTEGER,
      data       TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ride_photos_ride ON ride_photos(ride_id);`);
  // Small-operator tools: accessible rides, flights, group trips, repeating trips and loops.
  addColumn('rides', 'accessible', 'INTEGER NOT NULL DEFAULT 0'); // the rider asked for a wheelchair-accessible van
  addColumn('rides', 'flight', 'TEXT');           // e.g. "UA 1234" (cleared with the customer's details)
  addColumn('rides', 'bags', 'INTEGER');          // bags for a group or airport trip
  addColumn('rides', 'rider_status', 'TEXT');     // the rider tapped: landed | bags | curb
  addColumn('rides', 'rider_door', 'TEXT');       // "Door 3", from "At the curb"
  addColumn('rides', 'rider_status_at', 'TEXT');
  addColumn('rides', 'repeat_id', 'INTEGER');     // booked on its own from a repeating trip
  addColumn('vehicles', 'accessible', 'INTEGER NOT NULL DEFAULT 0'); // has a lift or ramp
  addColumn('ride_ratings', 'review_at', 'TEXT'); // a happy customer tapped "Leave a Google review" (counted once)
  addColumn('ride_ratings', 'hidden', 'INTEGER NOT NULL DEFAULT 0'); // a manager kept this comment from the driver
  addColumn('ride_ratings', 'driver_seen_at', 'TEXT'); // the driver has seen this thank-you
  addColumn('rides', 'ready_asked_at', 'TEXT'); // "your car is ready, reply READY" was texted (on the drop off) // the customer's language for texts and the tracking page: en (default) | es
  addColumn('users', 'break_kind', 'TEXT');   // set while on a break: break | lunch
  addColumn('users', 'break_at', 'TEXT');
  addColumn('users', 'break_back', 'TEXT');
  addColumn('users', 'tips_off', 'INTEGER NOT NULL DEFAULT 0'); // a manager turned tips off for this driver
  addColumn('users', 'tips', 'TEXT'); // the driver's own tip links, JSON [{service, handle}] (tips go straight to them)
  addColumn('rides', 'reach_by', 'TEXT');
  // Help between locations in a group (src/groups.js): the ride this location handed to another...
  addColumn('rides', 'handed_to', 'TEXT');   // the location that took it
  addColumn('rides', 'handed_url', 'TEXT');  // its tracking page (this one's tracking link sends the customer on)
  // ...and a ride this location took for another: where that location is.
  addColumn('rides', 'help_from', 'TEXT');
  addColumn('rides', 'help_place', 'TEXT');
  addColumn('rides', 'help_lat', 'REAL');
  addColumn('rides', 'help_lng', 'REAL');
  addColumn('rides', 'link_seen_at', 'TEXT');      // first time the customer opened their tracking link
  addColumn('rides', 'link_last_seen_at', 'TEXT'); // the latest (updated at most once a minute) // text | call | NULL: how the customer would like to be reached
  addColumn('users', 'lang', 'TEXT'); // the staff pages' language for this person: en (default) | es
  // Each shift: who, which van, when, and what their phone's GPS saw (for reports).
  db.exec(`CREATE TABLE IF NOT EXISTS shifts (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      driver_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      vehicle_id  INTEGER REFERENCES vehicles(id) ON DELETE SET NULL,
      vehicle_name TEXT,
      started_at  TEXT NOT NULL,
      ended_at    TEXT,
      ended_by    TEXT,                 -- driver | auto | sign-out
      miles       REAL NOT NULL DEFAULT 0,
      moving_s    INTEGER NOT NULL DEFAULT 0,
      gps_points  INTEGER NOT NULL DEFAULT 0,
      gps_gaps    INTEGER NOT NULL DEFAULT 0, -- times the phone went quiet for 2+ minutes
      longest_gap_s INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS shifts_started ON shifts(started_at);
    -- Drive-time lookups and address searches per day, and which service answered
    -- (stadia, ors, free, or estimate when no server did): for Settings → Map and the Server page.
    CREATE TABLE IF NOT EXISTS map_calls (
      day    TEXT NOT NULL,                -- 2026-12-28 (UTC)
      kind   TEXT NOT NULL,                -- drive or search
      source TEXT NOT NULL,
      n      INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, kind, source)
    );
    -- Server numbers per hour (every copy of the site adds its own): for the daily report.
    CREATE TABLE IF NOT EXISTS server_hours (
      hour     TEXT PRIMARY KEY,          -- 2026-11-17T21 (UTC)
      requests INTEGER NOT NULL DEFAULT 0,
      s4xx     INTEGER NOT NULL DEFAULT 0,
      s5xx     INTEGER NOT NULL DEFAULT 0,
      ms_total REAL NOT NULL DEFAULT 0,
      buckets  TEXT NOT NULL DEFAULT '[]', -- response-time histogram, see serverstats.js
      routes   TEXT NOT NULL DEFAULT '{}'  -- per kind of request: [count, ms total, slowest ms, errors]
    );
    -- Phones and computers each person has signed in from (a scrambled id per browser), for the
    -- "new sign-in" email (src/areas/sign-in/twostep.js).
    CREATE TABLE IF NOT EXISTS user_devices (
      user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      hash     TEXT NOT NULL,
      name     TEXT,
      first_at TEXT NOT NULL,
      last_at  TEXT NOT NULL,
      PRIMARY KEY (user_id, hash)
    );
    -- The saved daily report (shuttle + server), built at midnight and kept with the backups.
    CREATE TABLE IF NOT EXISTS daily_reports (
      day      TEXT PRIMARY KEY,
      built_at TEXT NOT NULL,
      data     TEXT NOT NULL
    );`);
  return db;
}

module.exports = { openDb };
