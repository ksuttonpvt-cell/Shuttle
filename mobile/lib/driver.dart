// The driver's live state: who's signed in, the rides, any ride offer, and the shift.
// Screens listen to this. It hears changes the moment the shuttle sends them (live updates),
// and also asks now and then in case a change was missed: every 30 s while live, every 6 s if not.
import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';

import 'api.dart';
import 'models.dart';
import 'offline.dart';
import 'steps.dart';
import 'store.dart';
import 'tracker.dart';
import 'i18n.dart';

enum Phase { starting, signedOut, notDriver, ready }

class Driver extends ChangeNotifier {
  Driver({Api? api, SessionStore? store, Tracker? tracker, LocalStore? local, this.alerts, this.voice, this.canUpdate = false, this.build = appBuild})
      : api = api ?? Api(),
        store = store ?? SessionStore(),
        local = local ?? MemoryLocal(),
        tracker = tracker ?? Tracker.disabled() {
    outbox = Outbox(this.local);
  }

  /// Where the last rides and the saved taps are kept on the phone.
  final LocalStore local;
  late final Outbox outbox;
  /// The shuttle can't be reached right now.
  bool offline = false;
  /// Showing the copy kept on the phone, from this time (no signal when the app opened).
  DateTime? savedCopyFrom;
  /// Saved taps the shuttle said no to when they were finally sent (shown once).
  final List<String> notSent = [];
  /// How many saved taps went through the last time the signal came back.
  int justSent = 0;
  Map<String, dynamic>? _ridesRaw;
  bool _flushing = false;

  final Api api;
  final SessionStore store;
  final Tracker tracker;
  final Alerts? alerts;
  /// This phone can install updates from the shuttle PC (Android builds made by GitHub).
  final bool canUpdate;
  final int build;
  /// A newer app is waiting on the shuttle PC.
  AppRelease? update;
  DateTime? _updateChecked;

  Phase phase = Phase.starting;
  Me? me;
  RideList rides = RideList(const []);
  Offer? offer;
  List<DriverInfo> drivers = const []; // for the Desk
  String? problem; // shown as a banner when the server can't be reached
  bool busy = false;
  DateTime? lastUpdate;

  Timer? _poll;
  StreamSubscription<String>? _live;
  Timer? _liveRetry;
  Timer? _soon;
  int _liveFails = 0;
  /// True while the shuttle's live updates are coming in.
  bool liveOn = false;
  /// False while the app is in the background (another app in front, or the screen off).
  bool awake = true;
  final Set<String> _seen = {};
  bool _firstLoad = true;
  int? _lastOfferId;

  // ---------- starting, signing in and out ----------

  // ---------- at the stop ----------
  /// The pick up the van is at right now (within [arriveMeters]) that still needs "I'm here".
  int? atStopId;
  final Set<int> _toldAtStop = {};
  void checkArrival(Fix p) {
    final m = me;
    if (m == null) return;
    Ride? at;
    for (final r in rides.rides) {
      if (r.lat == null || r.lng == null || mainStep(r, m.id).kind != StepKind.imHere) continue;
      if (metersBetween(p.lat, p.lng, r.lat!, r.lng!) <= arriveMeters) {
        at = r;
        break;
      }
    }
    if (at?.id != atStopId) {
      atStopId = at?.id;
      notifyListeners();
    }
    if (at != null && _toldAtStop.add(at.id)) {
      alerts?.atStop(at); // once per ride
      final words = bi("You've reached ${at.firstName}'s stop. Tap I'm here when you can.", 'Llegaste a la parada de ${at.firstName}. Toca Ya llegué cuando puedas.');
      if (alerts != null) {
        unawaited(sayAlert(words));
      } else if (readAloud) {
        voice?.say(bi("You've reached ${at.firstName}'s stop.", 'Llegaste a la parada de ${at.firstName}.'));
      }
    }
  }

  // ---------- alerts said out loud ----------
  /// Every alert starts with the same "heads up" sound, then its own sound (alerts.dart), and
  /// then the phone says what it's about, so a driver never has to look while driving.
  /// How long the alert's sound plays before the voice starts (tests set it to zero).
  Duration alertGap = const Duration(milliseconds: 1600);
  Future<void> sayAlert(String text) async {
    if (alerts == null || voice == null) return;
    await Future<void>.delayed(alertGap);
    await voice!.say(text);
  }

  /// The alerts a driver can hear on the Me tab, with what each one says.
  static const alertKinds = ['offer', 'assigned', 'waiting', 'stop'];
  String alertName(String kind) => switch (kind) {
        'offer' => bi('Ride near you (ding ding ding)', 'Viaje cerca de ti (din din din)'),
        'assigned' => bi('Ride given to you (ding-dong)', 'Viaje asignado a ti (din-don)'),
        'waiting' => bi('New ride waiting (one beep)', 'Viaje nuevo esperando (un pitido)'),
        _ => bi("You're at a stop (tick-tick)", 'Llegaste a una parada (tic-tic)'),
      };
  Future<void> hearAlert(String kind) async {
    alerts?.sample(kind);
    await sayAlert(switch (kind) {
      'offer' => bi('Sam is near the drop-off you’re on and needs a pick up. 0.3 miles away. Adds about 4 minutes. Answer when you’ve stopped.',
          'Sam está cerca de tu parada y necesita que lo recojan. A 0.3 millas. Agrega unos 4 minutos. Contesta cuando te detengas.'),
      'assigned' => bi('Ride given to you: Ned, pick up 9:56 AM.', 'Viaje asignado a ti: Ned, recoger 9:56 AM.'),
      'waiting' => bi('New ride waiting for a driver: Ned, pick up 9:56 AM.', 'Viaje nuevo esperando chofer: Ned, recoger 9:56 AM.'),
      _ => bi("You've reached Ned's stop. Tap I'm here when you can.", 'Llegaste a la parada de Ned. Toca Ya llegué cuando puedas.'),
    });
  }

  /// What a ride offer says out loud: who, how near, and how much longer the trip back takes.
  String offerWords(Offer o) {
    final who = o.customerName.split(' ').first;
    final near = o.rotation
        ? bi('on your way back', 'en tu camino de regreso')
        : o.busy
            ? bi('near the drop-off you’re on', 'cerca de tu parada')
            : bi('near you', 'cerca de ti');
    final far = o.miles == null ? bi("The address isn't on the map.", 'La dirección no está en el mapa.') : bi('${o.miles} miles away.', 'A ${o.miles} millas.');
    final back = o.extraMinutes != null ? bi(' Adds about ${o.extraMinutes} minutes.', ' Agrega unos ${o.extraMinutes} minutos.') : '';
    return o.type == 'pickup'
        ? bi('$who is $near and needs a pick up. $far$back Answer when you’ve stopped.', '$who está $near y necesita que lo recojan. $far$back Contesta cuando te detengas.')
        : bi('$who is waiting to be dropped off. $far$back Answer when you’ve stopped.', '$who espera para que lo lleves. $far$back Contesta cuando te detengas.');
  }

  /// A ride near you: heads up + ding ding ding, read out loud, ding ding ding ding, and all of it
  /// once more. It stops as soon as the offer is answered or ends; it never goes on and on.
  Future<void> _offerAlarm(Offer o) async {
    final a = alerts;
    if (a == null) return;
    bool still() => _lastOfferId == o.id && offer?.id == o.id && phase != Phase.signedOut; // checked after a pause, once `offer` is set
    a.offer(o);
    if (voice == null) return; // no voice on this phone: the notification says it all
    for (var round = 0; round < 2; round++) {
      if (round > 0) {
        await Future<void>.delayed(alertGap);
        if (!still()) return;
        a.offer(o);
      }
      await Future<void>.delayed(alertGap);
      if (!still()) return;
      await voice!.say(offerWords(o));
      if (!still()) return;
      a.offerMore(o);
    }
  }

  // ---------- read stops aloud ----------
  /// The phone says the next stop when it changes. Each driver turns it on for themselves (Me tab).
  final Voice? voice;
  bool readAloud = false;
  String? _spokenKey;
  Future<void> setReadAloud(bool on) async {
    readAloud = on;
    await local.write('read_aloud', on ? '1' : null);
    _spokenKey = null;
    if (on) speakNext();
    notifyListeners();
  }

  /// Says the next stop if it's new (another ride, or the same ride's next step).
  void speakNext() {
    final m = me;
    if (!readAloud || m == null || !m.onDuty) return;
    final r = nextRide(rides, m.id, onDuty: true);
    if (r == null || !isMine(r, m.id)) return;
    final key = '${r.id}:${r.status}';
    if (key == _spokenKey) return;
    _spokenKey = key;
    voice?.say(spokenStop(r, m.settings));
  }

  // ---------- the driver's own choices on this phone ----------
  /// English or Spanish (Me tab). Starts in the phone's language; the choice is kept on the phone.
  Future<void> setSpanish(bool es) async {
    Lang.es = es;
    await local.write('lang', es ? 'es' : 'en');
    _spokenKey = null; // the next stop is said again, in the new language
    notifyListeners();
  }
  Future<void> setNavApp(String app) async {
    NavApp.current = NavApp.names.containsKey(app) ? app : 'google';
    await local.write('nav_app', NavApp.current);
    notifyListeners();
  }

  Future<void> start() async {
    final lang = await local.read('lang');
    if (lang == 'es' || lang == 'en') Lang.es = lang == 'es';
    readAloud = await local.read('read_aloud') == '1';
    final nav = await local.read('nav_app');
    if (nav != null && NavApp.names.containsKey(nav)) NavApp.current = nav;
    final s = await store.load();
    if (s == null) return _set(Phase.signedOut);
    api.session = s;
    await outbox.load(s.base);
    await refresh(quiet: true);
    _schedule();
    _listen();
  }

  Future<SignInResult> signIn(String email, String password) async {
    final r = await api.signIn(email, password);
    await store.saveEmail(email.trim());
    if (r.session != null) await _signedIn(r.session!);
    return r;
  }

  Future<void> pickBusiness(BusinessChoice c) async => _signedIn(await api.useHandoff(c.url));

  Future<void> _signedIn(Session s) async {
    await store.save(s);
    await outbox.load(s.base);
    _firstLoad = true;
    _seen.clear();
    await refresh(quiet: true);
    _schedule();
    _listen();
  }

  Future<void> signOut() async {
    if (me?.onDuty == true) {
      try {
        await api.endShift();
      } catch (_) {/* signing out anyway */}
    }
    await tracker.stop();
    await api.signOut();
    await store.clear();
    _stopAll();
    final base = api.session?.base;
    await outbox.clear();
    if (base != null) await local.write('cache:$base', null);
    me = null;
    rides = RideList(const []);
    offer = null;
    _set(Phase.signedOut);
  }

  // ---------- keeping fresh ----------

  /// How often to check in, when live updates can't tell us. In the background only on shift,
  /// and slowly: the live line still brings new rides and offers the moment they happen.
  Duration? get pollEvery {
    if (awake) return Duration(seconds: liveOn ? 30 : 10);
    if (me?.onDuty != true) return null; // off shift in the background: nothing at all
    return Duration(seconds: liveOn ? 120 : 60);
  }

  /// Whether to keep the live line open: always in front, only on shift behind.
  bool get _wantLive => awake || me?.onDuty == true;

  void _schedule() {
    _poll?.cancel();
    _poll = null;
    final every = pollEvery;
    if (every != null && api.session != null) _poll = Timer.periodic(every, (_) => refresh(quiet: true));
  }

  /// The app went behind another app or the screen went off ([on] false), or came back.
  /// Off shift, the app then does nothing at all; on shift it keeps sharing the van's location
  /// and listening for new rides, and nothing else.
  void setAwake(bool on) {
    if (on == awake) return;
    awake = on;
    if (api.session == null) return;
    if (on) {
      refresh(quiet: true);
      if (_live == null) _listen();
      _schedule();
    } else {
      if (!_wantLive) _stopAll();
      _schedule();
    }
  }

  void _listen() {
    _live?.cancel();
    _liveRetry?.cancel();
    if (api.session == null || !_wantLive) return;
    _live = api.events().listen((event) {
      if (!liveOn) {
        liveOn = true;
        _liveFails = 0;
        _schedule();
      }
      if (event == 'moved') return; // vans moving: the regular check is enough for the app
      // Changes come in bursts: wait a moment, then fetch once.
      _soon?.cancel();
      _soon = Timer(const Duration(milliseconds: 250), () => refresh(quiet: true));
    }, onError: (Object e) => _lost(e), onDone: () => _lost(null), cancelOnError: true);
  }

  void _lost(Object? e) {
    _live = null;
    if (liveOn) {
      liveOn = false;
      _schedule(); // ask more often until live updates are back
    }
    if (api.session == null) return;
    if (e is ApiError && e.signedOut) {
      refresh(quiet: true);
      return;
    }
    if (e is ApiError && e.status == 404) return; // an older shuttle without live updates: keep asking
    _liveFails++;
    _liveRetry?.cancel();
    _liveRetry = Timer(Duration(seconds: min(60, 2 << min(_liveFails, 5))), _listen); // 4 s, 8 s… up to a minute
  }

  void _stopAll() {
    _poll?.cancel();
    _poll = null;
    _live?.cancel();
    _live = null;
    _liveRetry?.cancel();
    _soon?.cancel();
    liveOn = false;
  }

  Future<void> refresh({bool quiet = false}) async {
    if (api.session == null) return;
    await _flush();
    try {
      final mj = await api.get('/api/me');
      if (mj['user'] == null) throw ApiError('Please sign in.', status: 401);
      final m = Me.fromJson(mj);
      me = m;
      if (!m.isStaff) {
        _set(Phase.notDriver);
        return;
      }
      final rj = await api.get('/api/rides?scope=open');
      _ridesRaw = rj;
      _reapply();
      final list = RideList.fromJson(rj);
      _noticeNew(list, m);
      rides = list;
      offline = false;
      savedCopyFrom = null;
      unawaited(_saveCopy(mj));
      final o = m.canDrive && m.onDuty ? await api.offer() : null;
      if (m.canDesk) drivers = await api.drivers();
      final was = offer;
      if (o != null && o.id != _lastOfferId) {
        _lastOfferId = o.id;
        unawaited(_offerAlarm(o));
      }
      offer = o;
      if (was != null && o?.id != was.id) alerts?.offerDone(was);
      problem = null;
      lastUpdate = DateTime.now();
      unawaited(checkForUpdate());
      await _keepTracking(m);
      // The shift ended while the app was in the background (a manager ended it): go quiet.
      if (!awake && !_wantLive) _stopAll();
      phase = Phase.ready;
      speakNext();
      notifyListeners();
    } on ApiError catch (e) {
      if (e.signedOut) {
        await tracker.stop();
        await store.clear();
        api.session = null;
        _stopAll();
        return _set(Phase.signedOut);
      }
      offline = e.noSignal;
      if (e.noSignal && me == null) await _loadCopy();
      problem = e.noSignal ? (outbox.items.isEmpty ? tr('No signal. Showing your run as it was; it updates when you’re back online.') : tr('No signal. Your saved taps send by themselves when you’re back online.')) : e.message;
      if (phase == Phase.starting) phase = Phase.ready;
      notifyListeners();
      if (!quiet) rethrow;
    }
  }

  // ---------- with a bad signal ----------

  String get _copyKey => 'cache:${api.session?.base}';
  Future<void> _saveCopy([Map<String, dynamic>? mj]) async {
    final raw = _ridesRaw; if (raw == null || api.session == null) return;
    Map<String, dynamic>? meJson = mj;
    if (meJson == null) {
      final old = await local.read(_copyKey);
      if (old != null) meJson = (jsonDecode(old) as Map)['me'] as Map<String, dynamic>?;
    }
    if (meJson == null) return;
    await local.write(_copyKey, jsonEncode({'me': meJson, 'rides': raw, 'at': DateTime.now().toIso8601String()}));
  }

  /// Opened with no signal: show the run as it was the last time the phone heard from the shuttle.
  Future<void> _loadCopy() async {
    final raw = await local.read(_copyKey);
    if (raw == null) return;
    try {
      final j = jsonDecode(raw) as Map<String, dynamic>;
      me = Me.fromJson((j['me'] as Map).cast<String, dynamic>());
      _ridesRaw = (j['rides'] as Map).cast<String, dynamic>();
      _reapply();
      rides = RideList.fromJson(_ridesRaw!);
      savedCopyFrom = DateTime.tryParse(j['at'].toString());
      _firstLoad = false;
    } catch (_) {/* no usable copy */}
  }

  /// Sends the saved taps, oldest first. Stops at the first one that still can't get through.
  Future<void> _flush() async {
    if (outbox.items.isEmpty || _flushing || api.session == null) return;
    _flushing = true;
    var sent = 0;
    try {
      for (final p in [...outbox.items]) {
        try {
          await api.send(p.method, p.path, p.body);
          await outbox.remove(p);
          sent++;
        } on ApiError catch (e) {
          if (e.noSignal || e.signedOut) break;
          await outbox.remove(p); // the shuttle said no (the ride changed meanwhile): its version wins
          notSent.add('${p.label}: ${e.message}');
        }
      }
    } finally {
      _flushing = false;
    }
    if (sent > 0) justSent = sent;
  }

  /// Saved ride taps still waiting: show them as done on the rides the shuttle sent.
  void _reapply() {
    for (final p in outbox.items) {
      final m = RegExp(r'^/api/rides/(\d+)(/arrived)?$').firstMatch(p.path);
      if (m == null) continue;
      final id = int.parse(m.group(1)!);
      if (m.group(2) != null) {
        _patchRide(id, {'arrived_at': p.body['undo'] == true ? null : p.at.toUtc().toIso8601String()}, rebuild: false);
      } else if (p.body['status'] != null) {
        _patchRide(id, {'status': p.body['status']}, rebuild: false);
      }
    }
  }

  void _patchRide(int id, Map<String, dynamic> change, {bool rebuild = true}) {
    final raw = _ridesRaw; if (raw == null) return;
    final list = (raw['rides'] as List? ?? const []);
    for (final r in list) {
      if (r is Map && r['id'] == id) r.addAll(change);
    }
    if (change['status'] == 'completed' || change['status'] == 'cancelled') list.removeWhere((r) => r is Map && r['id'] == id);
    if (rebuild) rides = RideList.fromJson(raw);
  }

  /// Does a tap now, or (no signal) saves it to send later and shows it done right away with
  /// [whenSaved]. Taps made while others are still waiting go behind them, so the order holds.
  Future<String?> send(String label, String method, String path, Map<String, dynamic> body, {void Function()? whenSaved}) async {
    if (busy) return null;
    Future<String?> save() async {
      await outbox.add(label, method, path, body);
      whenSaved?.call();
      offline = true;
      unawaited(_saveCopy());
      return tr('No signal: saved. It sends by itself when you’re back online.');
    }

    busy = true;
    notifyListeners();
    try {
      if (outbox.items.isNotEmpty) {
        final r = await save();
        unawaited(refresh(quiet: true)); // maybe the signal is back already
        return r;
      }
      await api.send(method, path, body);
      await refresh(quiet: true);
      return null;
    } on ApiError catch (e) {
      if (e.noSignal) return save();
      if (e.signedOut) await refresh(quiet: true);
      return e.message;
    } finally {
      busy = false;
      notifyListeners();
    }
  }

  /// Moves a ride along (On my way, On board, Complete), even with no signal.
  Future<String?> rideStatus(Ride r, String status) => send('${r.firstName}: ${statusLabel[status] ?? status}', 'PATCH', '/api/rides/${r.id}', {'status': status},
      whenSaved: () => _patchRide(r.id, {'status': status}));

  /// I'm here (or, with [undo], not here yet), even with no signal.
  Future<String?> rideArrived(Ride r, {bool undo = false}) => send('${r.firstName}: ${undo ? tr('not here yet') : tr('I’m here')}', 'POST', '/api/rides/${r.id}/arrived', undo ? {'undo': true} : {},
      whenSaved: () => _patchRide(r.id, {'arrived_at': undo ? null : DateTime.now().toUtc().toIso8601String()}));

  /// The banner's "OK" on taps that couldn't be sent.
  void dismissNotSent() {
    notSent.clear();
    justSent = 0;
    notifyListeners();
  }

  /// Asks the shuttle PC for a newer app (at most every few hours, unless [now]).
  Future<void> checkForUpdate({bool now = false}) async {
    if (!canUpdate || build <= 0) return;
    if (!now && _updateChecked != null && DateTime.now().difference(_updateChecked!) < const Duration(hours: 3)) return;
    _updateChecked = DateTime.now();
    try {
      final r = await api.latestApp();
      final newer = r != null && r.build > build ? r : null;
      if (newer?.build != update?.build) {
        update = newer;
        notifyListeners();
      }
    } catch (_) {/* try again later */}
  }

  // A ride given to me, or a new ride waiting for a driver while I'm on shift: tell the driver.
  void _noticeNew(RideList list, Me m) {
    String key(Ride r) => '${r.id}:${r.driverId == m.id ? 'me' : 'open'}';
    final relevant = list.rides.where((r) => r.driverId == m.id || (r.driverId == null && m.onDuty));
    final fresh = relevant.where((r) => !_seen.contains(key(r))).toList();
    for (final r in relevant) {
      _seen.add(key(r));
    }
    if (_firstLoad) {
      _firstLoad = false;
      return;
    }
    if (fresh.isEmpty) return;
    alerts?.newRides(fresh, m.id);
    final r = fresh.first;
    final mine = r.driverId == m.id;
    final what = '${typeLabel[r.type]?.toLowerCase() ?? ''} ${clock(r.scheduledAt)}'.trim();
    unawaited(sayAlert(mine
        ? bi('Ride given to you: ${r.firstName}, $what.', 'Viaje asignado a ti: ${r.firstName}, $what.')
        : bi('New ride waiting for a driver: ${r.firstName}, $what.', 'Viaje nuevo esperando chofer: ${r.firstName}, $what.')));
  }

  Future<void> _keepTracking(Me m) async {
    if (m.onDuty) {
      await tracker.start(onPosition: (p) async {
        checkArrival(p);
        await api.sendLocation(lat: p.lat, lng: p.lng, heading: p.heading, speed: p.speed, battery: p.battery, charging: p.charging);
      });
    } else {
      await tracker.stop();
    }
  }

  // ---------- doing things ----------

  /// Runs an action, then refreshes. Errors come back as text for a message.
  Future<String?> act(Future<void> Function() action) async {
    if (busy) return null;
    busy = true;
    notifyListeners();
    try {
      await action();
      await refresh(quiet: true);
      return null;
    } on ApiError catch (e) {
      if (e.signedOut) await refresh(quiet: true);
      return e.message;
    } finally {
      busy = false;
      notifyListeners();
    }
  }

  Future<String?> startShift(int vehicleId) async {
    final ok = await tracker.ask();
    if (!ok) return tr('Location is off for Turas Driver. Turn it on in your phone’s settings so the desk and customers can see the van.');
    await alerts?.ask();
    return act(() => api.startShift(vehicleId));
  }

  Future<String?> startBreak(String kind, int minutes) => act(() => api.startBreak(kind, minutes));
  Future<String?> endBreak() => act(api.endBreak);

  /// [handBack]: rides still with me are handed back (on board: done; the rest back in line).
  Future<String?> endShift({bool handBack = false}) async {
    final r = await act(() => api.endShift(handBack: handBack));
    if (r == null) await tracker.stop();
    return r;
  }

  void _set(Phase p) {
    phase = p;
    notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _stopAll();
    super.dispose();
  }

  // A check that was already on its way when the screens closed finishes quietly.
  bool _disposed = false;
  @override
  void notifyListeners() {
    if (!_disposed) super.notifyListeners();
  }
}

/// Notifications on the phone (new rides, ride offers). Implemented in alerts.dart.
/// The phone's voice, for Read stops aloud (voice.dart). Off unless the driver turns it on.
abstract class Voice {
  Future<void> say(String text);
}

abstract class Alerts {
  Future<void> ask();
  void newRides(List<Ride> rides, int me);
  /// A ride near you: heads up, then ding ding ding.
  void offer(Offer o);
  /// After the offer is read out loud: ding ding ding ding.
  void offerMore(Offer o);
  /// The offer was answered or ended: take the notification away.
  void offerDone(Offer o);
  /// The van has reached a pick up the driver hasn't said "I'm here" for yet.
  void atStop(Ride r);
  /// Me tab, Hear each alert: that alert's sound, as a sample notification.
  void sample(String kind);
}
