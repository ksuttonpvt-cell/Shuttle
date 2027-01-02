import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:flutter_test/flutter_test.dart';
import 'package:turas_driver/api.dart';
import 'package:turas_driver/es.dart';
import 'package:turas_driver/i18n.dart';
import 'package:turas_driver/driver.dart';
import 'package:turas_driver/main.dart';
import 'package:turas_driver/models.dart';
import 'package:turas_driver/steps.dart';
import 'package:turas_driver/offline.dart';
import 'package:turas_driver/tracker.dart';
import 'package:turas_driver/ui/book.dart';
import 'package:turas_driver/ui/crew.dart';
import 'package:turas_driver/ui/parts.dart';
import 'package:turas_driver/ui/ride.dart';
import 'package:turas_driver/ui/team.dart';

import 'fake_server.dart';

class RecordVoice implements Voice {
  final List<String> said = [];
  @override
  Future<void> say(String text) async => said.add(text);
}

class RecordAlerts implements Alerts {
  final List<String> shown = [];
  @override
  Future<void> ask() async {}
  @override
  void newRides(List<Ride> rides, int me) => shown.add('rides:${rides.map((r) => r.customerName).join(',')}');
  @override
  void offer(Offer o) => shown.add('offer:${o.customerName}');
  @override
  void offerMore(Offer o) => shown.add('offerMore:${o.customerName}');
  @override
  void offerDone(Offer o) => shown.add('offerDone:${o.customerName}');
  @override
  void atStop(Ride r) => shown.add('atStop:${r.customerName}');
  @override
  void sample(String kind) => shown.add('sample:$kind');
}

Ride ride(Map<String, dynamic> j) => Ride.fromJson(j);

/// The fake shuttle plus a live-updates line the test can talk down.
class LiveClient extends http.BaseClient {
  LiveClient(this.inner);
  final http.Client inner;
  StreamController<List<int>>? line;
  String? cookie;
  Uri? url;
  int opened = 0;
  final List<StreamController<List<int>>> lines = [];
  int get openNow => lines.where((l) => l.hasListener).length;
  /// Lines nobody reads but nobody closed either (they'd stay open on a real phone).
  int get dangling => lines.where((l) => !l.hasListener && !l.isClosed && !_cancelled.contains(l)).length;
  final Set<StreamController<List<int>>> _cancelled = {};
  @override
  Future<http.StreamedResponse> send(http.BaseRequest req) async {
    if (!req.url.path.endsWith('/api/events')) return inner.send(req);
    cookie = req.headers['Cookie'];
    url = req.url;
    opened++;
    final l = StreamController<List<int>>();
    l.onCancel = () => _cancelled.add(l);
    line = l;
    lines.add(l);
    return http.StreamedResponse(line!.stream, 200, headers: {'content-type': 'text/event-stream'});
  }
  void say(String text) => line!.add(utf8.encode(text));
}

void main() {
  teamMapOn = false; // no web view in tests
  group('steps', () {
    final s = Settings.fromJson({'dealer_name': 'Pine Valley', 'place': 'dealership', 'dealer_lat': '40', 'dealer_lng': '-105', 'arrive_wait_min': '5'});
    Map<String, dynamic> base(String status, {int? driver = 7, String type = 'pickup', String? arrived}) =>
        {'id': 1, 'customer_name': 'Riley Rider', 'type': type, 'status': status, 'address': '1 Main', 'lat': 41.0, 'lng': -104.0, 'driver_id': driver, 'arrived_at': arrived};

    test('one big button, in order', () {
      expect(mainStep(ride(base('requested', driver: null)), 7).kind, StepKind.take);
      expect(mainStep(ride(base('assigned')), 7).kind, StepKind.onMyWay);
      expect(mainStep(ride(base('en_route')), 7).kind, StepKind.imHere);
      expect(mainStep(ride(base('en_route', arrived: DateTime.now().toIso8601String())), 7).kind, StepKind.onBoard);
      expect(mainStep(ride(base('onboard')), 7).kind, StepKind.complete);
      expect(mainStep(ride(base('assigned', driver: 9)), 7).kind, StepKind.none, reason: "someone else's ride");
    });

    test('navigates to the customer, then back to the business', () {
      expect(nextPlace(ride(base('assigned')), s).toBusiness, false);
      expect(nextPlace(ride(base('onboard')), s).toBusiness, true);
      expect(nextPlace(ride(base('assigned', type: 'dropoff')), s).toBusiness, true, reason: 'drop offs start at the business');
      expect(nextPlace(ride(base('onboard', type: 'dropoff')), s).toBusiness, false);
      expect(directionsUrl(nextPlace(ride(base('assigned')), s)).toString(), contains('destination=41.0%2C-104.0'));
    });

    test('no-show only after the wait time', () {
      final now = DateTime.now();
      expect(canNoShow(ride(base('en_route', arrived: now.subtract(const Duration(minutes: 2)).toIso8601String())), s, now), false);
      expect(canNoShow(ride(base('en_route', arrived: now.subtract(const Duration(minutes: 6)).toIso8601String())), s, now), true);
      expect(noShowReason(ride(base('en_route', arrived: now.subtract(const Duration(minutes: 7)).toIso8601String())), now), contains('waited 7 min'));
    });

    test('rides come in the suggested order', () {
      final l = RideList.fromJson({'rides': [base('assigned')..['id'] = 1, base('requested', driver: null)..['id'] = 2], 'queue': [2, 1]});
      expect(l.rides.map((r) => r.id), [2, 1]);
      expect(l.mine(7).map((r) => r.id), [1]);
      expect(l.waiting().map((r) => r.id), [2]);
      expect(nextRide(l, 7, onDuty: true)!.id, 1, reason: 'my own ride before a waiting one');
    });
  });

  group('signing in', () {
    test('signs in through the shared sign-in and keeps the business address', () async {
      final f = FakeShuttle();
      final api = Api(client: f.client, site: 'https://turaslubtha.com');
      final r = await api.signIn('dana@drivers.test', 'drive-pass-1');
      expect(r.session!.base, 'https://turaslubtha.com/pinevalley');
      expect(r.session!.sid, 'SECRET123');
      expect((await api.me()).name, 'Dana Driver');
      expect(f.calls, contains('GET /pinevalley/api/me'));
    });

    test('a wrong password says so; two businesses give a choice', () async {
      final f = FakeShuttle();
      final api = Api(client: f.client, site: 'https://turaslubtha.com');
      expect(() => api.signIn('dana@drivers.test', 'nope'), throwsA(isA<ApiError>().having((e) => e.message, 'message', 'Email or password is incorrect.')));
      final r = await api.signIn('two@drivers.test', 'x');
      expect(r.choices.map((c) => c.name), ['Pine Valley Auto', 'Lakeside Hotel']);
    });
  });

  test('notes from before at the same address come with a ride', () {
    final r = Ride.fromJson({'id': 1, 'customer_name': 'Ana', 'type': 'pickup', 'status': 'assigned', 'address': '1 Main', 'place_notes': ['Gate code 4411', 'Back door']});
    expect(r.placeNotes, ['Gate code 4411', 'Back door']);
    expect(Ride.fromJson({'id': 2, 'customer_name': 'Bo', 'type': 'pickup', 'status': 'assigned', 'address': '2 Main'}).placeNotes, isEmpty);
    expect(Ride.fromJson({'id': 3, 'customer_name': 'Cy', 'type': 'pickup', 'status': 'assigned', 'address': '3 Main', 'reach_by': 'call'}).reachBy, 'call');
    expect(Ride.fromJson({'id': 4, 'customer_name': 'Di', 'type': 'pickup', 'status': 'assigned', 'address': '4 Main', 'reach_by': 'fax'}).reachBy, isNull);
    final helped = Ride.fromJson({'id': 5, 'customer_name': 'Ed', 'type': 'dropoff', 'status': 'requested', 'address': '5 Main', 'help_from': 'Acme North', 'help_place': '1 Main St'});
    expect([helped.helpFrom, helped.helpPlace], ['Acme North', '1 Main St']);
    expect(ShiftSummary.fromJson({'rides': {'done': 3}, 'thanks': 2}).thanks, 2);
  });

  test('tip links from the shuttle', () {
    final me = Me.fromJson({
      'user': {'id': 3, 'name': 'Sam Rivera', 'role': 'driver', 'roles': ['driver'], 'on_duty': false,
        'tips': [{'service': 'venmo', 'service_name': 'Venmo', 'handle': 'Sam-Rivera', 'show': '@Sam-Rivera', 'url': 'https://venmo.com/u/Sam-Rivera'},
          {'service': 'zelle', 'service_name': 'Zelle', 'handle': 'sam@example.com', 'show': 'sam@example.com', 'url': null}]},
      'settings': {},
    });
    expect(me.tips.map((t) => t.show), ['@Sam-Rivera', 'sam@example.com']);
    expect(me.tips.last.url, isNull);
    expect(Me.fromJson({'user': {'id': 1, 'name': 'A', 'role': 'driver'}, 'settings': {}}).tips, isEmpty, reason: 'older shuttles: none');
    expect(me.tipsAllowed, isTrue);
    expect(Me.fromJson({'user': {'id': 1, 'name': 'A', 'role': 'driver', 'tips_allowed': false}, 'settings': {}}).tipsAllowed, isFalse);
  });

  test('call and text choices from the business', () {
    final hidden = Settings.fromJson({'phone_calls': 'hidden', 'phone_texts': 'gvoice'});
    expect(hidden.callMode, 'hidden');
    expect(hidden.textMode, 'gvoice');
    expect(hidden.callsThroughBusiness, isFalse);
    final line = Settings.fromJson({'phone_calls': 'dealership', 'phone_texts': 'dealership'});
    expect(line.callsThroughBusiness, isTrue);
    expect(line.textsThroughBusiness, isTrue);
    expect(Settings.fromJson({}).callMode, 'personal');
    // Not set up yet: no Call / Text buttons. Older servers don't say, so they stay.
    final off = Settings.fromJson({'can_call': false, 'can_text': false});
    expect([off.canCall, off.canText], [false, false]);
    expect([Settings.fromJson({}).canCall, Settings.fromJson({}).canText], [true, true]);
  });

  test('Spanish: every fixed piece of text in the app has its Spanish (es.dart)', () {
    final missing = <String>{};
    final lit = RegExp(r"""\btr\(('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\)""");
    for (final f in Directory('lib').listSync(recursive: true).whereType<File>().where((f) => f.path.endsWith('.dart') && !f.path.endsWith('es.dart'))) {
      for (final m in lit.allMatches(f.readAsStringSync())) {
        final key = m[1]!.substring(1, m[1]!.length - 1).replaceAll(r"\'", "'").replaceAll(r'\$', r'$');
        if (!esText.containsKey(key)) missing.add('$key  (${f.path})');
      }
    }
    expect(missing, isEmpty, reason: 'Add these to lib/es.dart');
  });

  test('Spanish: labels, the next stop said aloud, and places', () {
    final s = Settings.fromJson({'place': 'dealership'});
    final r = Ride.fromJson({'id': 1, 'customer_name': 'Riley Rider', 'type': 'pickup', 'status': 'assigned', 'address': '1520 Pearl St', 'lang': 'es'});
    expect(r.lang, 'es');
    Lang.es = true;
    try {
      expect(statusLabel['en_route'], 'En camino');
      expect(spokenStop(r, s), 'Siguiente parada: recoger a Riley Rider en 1520 Pearl St.');
      expect(routeLine(r, s), '1520 Pearl St → el concesionario');
      expect(toPlaceEs('dealership'), 'al concesionario');
      expect(tr('Not in the table yet'), 'Not in the table yet', reason: 'missing Spanish shows the English');
    } finally {
      Lang.es = false;
    }
    expect(statusLabel['en_route'], 'On the way');
  });

  test('directions open the maps app the driver picked', () {
    final p = Place(lat: 40.01, lng: -105.27, address: '1520 Pearl St', toBusiness: false);
    expect(directionsUrl(p, app: 'google').toString(), startsWith('https://www.google.com/maps/dir/?api=1&destination=40.01%2C-105.27'));
    expect(directionsUrl(p, app: 'waze').toString(), 'https://waze.com/ul?ll=40.01%2C-105.27&navigate=yes');
    expect(directionsUrl(p, app: 'apple').toString(), 'https://maps.apple.com/?daddr=40.01%2C-105.27&dirflg=d');
    expect(directionsUrl(Place(address: '9 Elm St', toBusiness: false), app: 'waze').queryParameters['q'], '9 Elm St');
    expect(metersBetween(40.01, -105.27, 40.0110, -105.27), closeTo(111, 2));
  });

  test('my hours from the shuttle', () {
    final h = MyHours.fromJson({'week': '2026-12-07', 'prev': '2026-11-30', 'next': '2026-12-14', 'today': '2026-12-09',
      'days': [{'day': '2026-12-07', 'in': '08:00', 'out': '16:30', 'paid_min': 480, 'break_min': 30, 'planned': '08:00–16:00'}], 'totals': {'paid_min': 480}});
    expect([h.paidMin, h.days.single.clockOut, h.days.single.breakMin], [480, '16:30', 30]);
    expect(hoursText(480), '8 h'); expect(hoursText(510), '8 h 30 min'); expect(hoursText(45), '45 min');
  });

  group('the driver', () {
    test('read stops aloud: off until the driver turns it on, then each new next stop once', () async {
      final f = FakeShuttle(onDuty: true);
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      f.signedIn = true;
      final voice = RecordVoice();
      final d = Driver(api: Api(client: f.client), store: store, voice: voice);
      await d.start();
      expect(d.readAloud, isFalse);
      expect(voice.said, isEmpty, reason: 'off by default: nothing is said');
      await d.setReadAloud(true);
      expect(voice.said, ['Next stop: pick up Riley Rider at 1520 Pearl St.']);
      expect(await d.local.read('read_aloud'), '1', reason: 'kept on the phone');
      await d.refresh();
      expect(voice.said.length, 1, reason: 'the same stop is said once');
      f.rides.first['status'] = 'onboard';
      await d.refresh();
      expect(voice.said.last, 'Riley is on board. Head back to the dealership.');
      d.checkArrival(const Fix(lat: 40.0105, lng: -105.2702)); // onboard: no "I'm here" needed, nothing said
      expect(voice.said.length, 2);
      await d.setReadAloud(false);
      f.rides.first['status'] = 'completed';
      await d.refresh();
      expect(voice.said.length, 2, reason: 'off again: quiet');
      d.dispose();
    });

    test('at the stop: the app notices once, and the Today card says so', () async {
      final f = FakeShuttle(onDuty: true);
      f.rides.first['status'] = 'en_route'; // Riley: on the way to the pick up
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      f.signedIn = true;
      final alerts = RecordAlerts();
      final d = Driver(api: Api(client: f.client), store: store, alerts: alerts);
      await d.start();
      d.checkArrival(const Fix(lat: 40.03, lng: -105.27)); // 2 km away
      expect(d.atStopId, isNull);
      d.checkArrival(const Fix(lat: 40.0105, lng: -105.2702)); // about 60 m
      expect(d.atStopId, 11);
      d.checkArrival(const Fix(lat: 40.0104, lng: -105.2701));
      expect(alerts.shown.where((x) => x.startsWith('atStop')).toList(), ['atStop:Riley Rider'], reason: 'once per ride');
      d.dispose();
    });

    test('new rides buzz the phone (but not the ones already there)', () async {
      final f = FakeShuttle(onDuty: true);
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      f.signedIn = true;
      final alerts = RecordAlerts();
      final d = Driver(api: Api(client: f.client), store: store, alerts: alerts);
      await d.start();
      expect(d.phase, Phase.ready);
      expect(alerts.shown, isEmpty, reason: 'nothing new on first look');
      f.rides.add(f.rides.last.map((k, v) => MapEntry(k, v))..['id'] = 14..['customer_name'] = 'Jo New');
      f.offer = {'id': 5, 'ride_id': 14, 'customer_name': 'Jo New', 'type': 'pickup', 'address': '9 Elm', 'seconds_left': 45};
      await d.refresh();
      expect(alerts.shown, ['rides:Jo New', 'offer:Jo New']);
      await d.refresh();
      expect(alerts.shown.length, 2, reason: 'once only');
      d.dispose();
    });

    test('a ride near you: heads up and dings, read out loud, more dings, twice; new rides are said too', () async {
      final f = FakeShuttle(onDuty: true);
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      f.signedIn = true;
      final alerts = RecordAlerts();
      final voice = RecordVoice();
      final d = Driver(api: Api(client: f.client), store: store, alerts: alerts, voice: voice)..alertGap = Duration.zero;
      await d.start();
      f.rides.add(f.rides.last.map((k, v) => MapEntry(k, v))..['id'] = 14..['customer_name'] = 'Jo New'..['driver_id'] = null);
      f.offer = {'id': 5, 'ride_id': 14, 'customer_name': 'Jo New', 'type': 'pickup', 'address': '9 Elm', 'seconds_left': 45,
        'miles': 0.3, 'minutes': 1, 'extra_minutes': 4, 'busy': 1, 'moving': 1};
      await d.refresh();
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(alerts.shown, ['rides:Jo New', 'offer:Jo New', 'offerMore:Jo New', 'offer:Jo New', 'offerMore:Jo New']);
      expect(voice.said.where((x) => x.startsWith('Jo is near the drop-off')).length, 2, reason: 'read out loud twice');
      expect(voice.said.firstWhere((x) => x.startsWith('Jo is')), 'Jo is near the drop-off you’re on and needs a pick up. 0.3 miles away. Adds about 4 minutes. Answer when you’ve stopped.');
      expect(voice.said.any((x) => x.startsWith('New ride waiting for a driver: Jo')), isTrue, reason: 'new rides are said too');
      expect(d.offer!.extraMinutes, 4);
      expect(d.offer!.moving, isTrue);
      // Answered elsewhere: the offer goes away and so does its notification.
      f.offer = null;
      await d.refresh();
      expect(alerts.shown.last, 'offerDone:Jo New');
      d.dispose();
    });

    test('a ride offer stops ringing as soon as it is answered', () async {
      final f = FakeShuttle(onDuty: true);
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      f.signedIn = true;
      final alerts = RecordAlerts();
      final voice = RecordVoice();
      final d = Driver(api: Api(client: f.client), store: store, alerts: alerts, voice: voice)..alertGap = const Duration(milliseconds: 30);
      await d.start();
      f.offer = {'id': 6, 'ride_id': 14, 'customer_name': 'Kim Quick', 'type': 'pickup', 'address': '9 Elm', 'seconds_left': 45};
      await d.refresh();
      f.offer = null; // taken before the voice starts
      await d.refresh();
      await Future<void>.delayed(const Duration(milliseconds: 200));
      expect(alerts.shown.where((x) => x.contains('Kim')).toList(), ['offer:Kim Quick', 'offerDone:Kim Quick']);
      expect(voice.said.where((x) => x.contains('Kim')), isEmpty);
      d.dispose();
    });

    test('live updates: a change on the shuttle shows up right away', () async {
      final f = FakeShuttle(onDuty: true);
      f.signedIn = true;
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      final live = LiveClient(f.client);
      final d = Driver(api: Api(client: live), store: store);
      await d.start();
      await Future<void>.delayed(Duration.zero);
      expect(live.cookie, 'sid=SECRET123');
      live.say('retry: 4000\n\nevent: hello\ndata: {}\n\n');
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(d.liveOn, isTrue);
      final before = d.rides.rides.length;
      f.rides.add(f.rides.last.map((k, v) => MapEntry(k, v))..['id'] = 15..['customer_name'] = 'Lee Live');
      live.say(': ping\n\nevent: rides\ndata: {}\n\n');
      await Future<void>.delayed(const Duration(milliseconds: 400));
      expect(d.rides.rides.length, before + 1);
      // The line drops: back to asking often, and it tries again.
      await live.line!.close();
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(d.liveOn, isFalse);
      d.dispose();
    });

    test('battery: in the background the app rests (off shift: nothing at all; on shift: only the live line)', () async {
      Future<(Driver, LiveClient, FakeShuttle)> open({required bool onDuty}) async {
        final f = FakeShuttle(onDuty: onDuty)..signedIn = true;
        final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
        final live = LiveClient(f.client);
        final d = Driver(api: Api(client: live), store: store);
        await d.start();
        await Future<void>.delayed(Duration.zero);
        live.say('event: hello\ndata: {}\n\n');
        await Future<void>.delayed(const Duration(milliseconds: 20));
        return (d, live, f);
      }

      // Off shift.
      var (d, live, _) = await open(onDuty: false);
      expect(live.url!.queryParameters['skip'], 'moved', reason: 'no "a van moved" every few seconds');
      expect(d.pollEvery, const Duration(seconds: 30));
      d.setAwake(false);
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(live.line!.hasListener, isFalse, reason: 'the live line is closed');
      expect(d.pollEvery, isNull, reason: 'and no checking in');
      d.setAwake(true);
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(live.opened, 2, reason: 'back in front: live again');
      expect(live.line!.hasListener, isTrue);
      d.dispose();

      // On shift: still told about new rides right away, and a slow check in case the line drops.
      (d, live, _) = await open(onDuty: true);
      d.setAwake(false);
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(live.line!.hasListener, isTrue);
      expect(live.opened, 1);
      expect(d.pollEvery, const Duration(seconds: 120));
      d.dispose();
    });

    test('battery: a manager ends the shift while the app is behind: the app goes quiet; the line drops on shift: it comes back', () async {
      final f = FakeShuttle(onDuty: true)..signedIn = true;
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      final live = LiveClient(f.client);
      final d = Driver(api: Api(client: live), store: store);
      await d.start();
      await Future<void>.delayed(Duration.zero);
      live.say('event: hello\ndata: {}\n\n');
      await Future<void>.delayed(const Duration(milliseconds: 20));
      d.setAwake(false);
      // On shift, the line drops (a tunnel blip): it tries again by itself, slowly checking meanwhile.
      await live.line!.close();
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(d.liveOn, isFalse);
      expect(d.pollEvery, const Duration(seconds: 60));
      await Future<void>.delayed(const Duration(milliseconds: 4200)); // the first retry is after 4 s
      expect(live.opened, 2, reason: 'reconnected in the background, on shift');
      live.say('event: hello\ndata: {}\n\n');
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(d.pollEvery, const Duration(seconds: 120));
      // The manager ends the shift from the desk.
      f.onDuty = false;
      live.say('event: drivers\ndata: {}\n\n');
      await Future<void>.delayed(const Duration(milliseconds: 400));
      expect(d.me?.onDuty, isFalse);
      expect(live.line!.hasListener, isFalse, reason: 'off shift behind: the line is closed');
      expect(d.pollEvery, isNull);
      d.dispose();
    });

    test('battery: flipping in and out of the app fast never leaves extra live lines open', () async {
      for (final onDuty in [false, true]) {
        final f = FakeShuttle(onDuty: onDuty)..signedIn = true;
        final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
        final live = LiveClient(f.client);
        final d = Driver(api: Api(client: live), store: store);
        await d.start();
        for (var i = 0; i < 12; i++) {
          d.setAwake(i.isOdd);
          if (i % 3 == 0) await Future<void>.delayed(Duration.zero); // some flips before the line even opens
        }
        d.setAwake(true);
        await Future<void>.delayed(const Duration(milliseconds: 50));
        expect(live.openNow, 1, reason: 'on shift: $onDuty');
        d.setAwake(false);
        await Future<void>.delayed(const Duration(milliseconds: 50));
        expect(live.openNow, onDuty ? 1 : 0, reason: 'on shift: $onDuty');
        d.dispose();
        await Future<void>.delayed(const Duration(milliseconds: 50));
        expect(live.openNow, 0, reason: 'closed when the app closes');
        expect(live.dangling, 0, reason: 'none left open half-way');
      }
    });

    test('battery: parked vans send their location every 30 s, moving ones every 8 s', () {
      bool send(int secs, double? m, double speed) => Tracker.shouldSend(since: Duration(seconds: secs), moved: m, speed: speed);
      expect(send(0, null, 0), isTrue, reason: 'the first one');
      expect(send(8, 3, 0), isFalse, reason: 'parked');
      expect(send(29, 3, 0), isTrue);
      expect(send(8, 60, 12), isTrue, reason: 'driving');
      expect(send(3, 20, 12), isFalse);
      expect(send(3, 45, 12), isTrue, reason: '40 m already');
    });

    test('a newer app on the shuttle PC is offered (Android builds only)', () async {
      final f = FakeShuttle(onDuty: false)..signedIn = true;
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'S');
      f.latestApp = {'build': 12, 'version': '1.0.0', 'size': 100, 'url': '/download/turas-driver.apk', 'sha256': 'abc'};
      final d = Driver(api: Api(client: f.client), store: store, canUpdate: true, build: 10);
      await d.start();
      await d.checkForUpdate(now: true);
      expect(d.update?.build, 12);
      expect(d.update?.url, 'https://turaslubtha.com/download/turas-driver.apk');
      // Already on the newest: nothing offered. Hand-made builds and iPhones never ask.
      final same = Driver(api: Api(client: f.client), store: store, canUpdate: true, build: 12);
      await same.checkForUpdate(now: true);
      expect(same.update, isNull);
      final iphone = Driver(api: Api(client: f.client), store: store, canUpdate: false, build: 10);
      await iphone.checkForUpdate(now: true);
      expect(iphone.update, isNull);
      d.dispose();
    });

    test('signed out elsewhere: back to sign in', () async {
      final f = FakeShuttle();
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'OLD');
      final d = Driver(api: Api(client: f.client), store: store);
      await d.start();
      expect(d.phase, Phase.signedOut);
      expect(store.s, isNull);
    });
  });

  group('screens', () {
    testWidgets('battery: every screen rests in the background, not only the main one (not a driver, signing in…)', (tester) async {
      for (final role in ['customer', 'driver']) {
        final f = FakeShuttle(onDuty: false, role: role)..signedIn = true;
        final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
        final d = Driver(api: Api(client: f.client), store: store);
        await tester.pumpWidget(TurasDriverApp(driver: d));
        await tester.runAsync(d.start);
        await tester.pumpAndSettle();
        expect(d.phase, role == 'customer' ? Phase.notDriver : Phase.ready);
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
        expect(d.awake, isFalse, reason: role);
        expect(d.pollEvery, isNull, reason: '$role: nothing at all off shift');
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        expect(d.awake, isTrue, reason: role);
        await tester.pumpWidget(const SizedBox());
        d.dispose();
      }
    });

    testWidgets('update banner: the message reads across the screen, with an Update button under it', (tester) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 2.6;
      addTearDown(tester.view.reset);
      final f = FakeShuttle(onDuty: false)..signedIn = true;
      f.latestApp = {'build': 30, 'version': '1.0.2', 'size': 100, 'url': '/download/turas-driver.apk', 'sha256': 'abc'};
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      final d = Driver(api: Api(client: f.client), store: store, canUpdate: true, build: 27);
      await tester.pumpWidget(TurasDriverApp(driver: d));
      await tester.runAsync(() async { await d.start(); await d.checkForUpdate(now: true); });
      await tester.pumpAndSettle();
      expect(d.update?.build, 30);
      final msg = find.textContaining('new version of Turas Driver');
      expect(msg, findsOneWidget);
      expect(tester.getSize(msg).width, greaterThan(200), reason: 'not squeezed into one letter per line');
      expect(tester.getSize(msg).height, lessThan(80));
      final btn = find.widgetWithText(FilledButton, 'Update');
      expect(btn, findsOneWidget);
      expect(tester.getTopLeft(btn).dy, greaterThan(tester.getTopLeft(msg).dy), reason: 'the button is under the message');
      d.dispose();
    });

    testWidgets('start a shift: today’s planned shift shows, the checklist comes first (a problem goes along), My shifts on Me', (tester) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 2.6;
      addTearDown(tester.view.reset);
      final f = FakeShuttle(onDuty: false, checklistOn: true)..signedIn = true;
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      final d = Driver(api: Api(client: f.client), store: store);
      await tester.pumpWidget(TurasDriverApp(driver: d));
      await tester.runAsync(d.start);
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      expect(find.textContaining('Your shift today: 7:30am–4pm in Shuttle 1'), findsOneWidget);
      await tester.runAsync(() async {
        await tester.tap(find.widgetWithText(FilledButton, 'Start shift'));
        await Future<void>.delayed(const Duration(milliseconds: 50));
      });
      await tester.pumpAndSettle();
      expect(find.text('Check Shuttle 1'), findsOneWidget);
      expect(f.onDuty, false, reason: 'not on shift until the checklist is sent');
      // Lights: a problem.
      final lights = find.ancestor(of: find.text('Lights and signals work'), matching: find.byType(Row));
      await tester.tap(find.descendant(of: lights, matching: find.text('Problem')));
      await tester.pumpAndSettle();
      await tester.enterText(find.widgetWithText(TextField, 'Note (optional)'), 'Left blinker out');
      await tester.enterText(find.widgetWithText(TextField, 'Odometer (optional)'), '18,410');
      await tester.runAsync(() async {
        await tester.tap(find.widgetWithText(FilledButton, 'Send and start shift'));
        await Future<void>.delayed(const Duration(milliseconds: 80));
      });
      await tester.pumpAndSettle();
      expect(f.checksSent.single['vehicle_id'], 1);
      expect((f.checksSent.single['items'] as List).firstWhere((i) => i['item'] == 'Lights and signals work')['ok'], false);
      expect(f.checksSent.single['note'], 'Left blinker out');
      expect(f.checksSent.single['odometer'], 18410);
      expect(f.onDuty, true);
      expect(f.vehicleId, 1);
      // Me: my shifts.
      await tester.tap(find.text('Me'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      expect(find.text('My shifts'), findsOneWidget);
      final card = find.ancestor(of: find.text('My shifts'), matching: find.byType(Card));
      expect(find.descendant(of: card, matching: find.text('Today')), findsOneWidget);
      expect(find.descendant(of: card, matching: find.text('Tomorrow')), findsOneWidget);
      expect(find.textContaining('Parts run at 10:30'), findsOneWidget);
      d.dispose();
    });

    testWidgets('checklist off (or already done): Start shift goes straight on', (tester) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 2.6;
      addTearDown(tester.view.reset);
      final f = FakeShuttle(onDuty: false, checklistOn: true)..signedIn = true;
      f.checksSent.add({'vehicle_id': 1}); // done earlier today
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      final d = Driver(api: Api(client: f.client), store: store);
      await tester.pumpWidget(TurasDriverApp(driver: d));
      await tester.runAsync(d.start);
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      await tester.runAsync(() async {
        await tester.tap(find.widgetWithText(FilledButton, 'Start shift'));
        await Future<void>.delayed(const Duration(milliseconds: 80));
      });
      await tester.pumpAndSettle();
      expect(find.textContaining('Check Shuttle'), findsNothing);
      expect(f.onDuty, true);
      d.dispose();
    });

    testWidgets('sign in, start a shift, and run a ride with the big button', (tester) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 2.6;
      addTearDown(tester.view.reset);
      final f = FakeShuttle();
      final d = Driver(api: Api(client: f.client, site: 'https://turaslubtha.com'), store: MemoryStore());
      await tester.pumpWidget(TurasDriverApp(driver: d));
      await tester.runAsync(d.start);
      await tester.pumpAndSettle();
      expect(find.text('Sign in'), findsWidgets);

      await tester.enterText(find.widgetWithText(TextField, 'Email'), 'dana@drivers.test');
      await tester.enterText(find.widgetWithText(TextField, 'Password'), 'drive-pass-1');
      await tester.runAsync(() async {
        await tester.tap(find.widgetWithText(FilledButton, 'Sign in'));
        await Future<void>.delayed(const Duration(milliseconds: 50));
      });
      await tester.pumpAndSettle();
      expect(find.text('Start your shift'), findsOneWidget);
      expect(find.text('Pine Valley Auto'), findsWidgets);

      // The only usable van is picked already (the loaner isn't offered).
      await tester.runAsync(() async {
        await tester.tap(find.widgetWithText(FilledButton, 'Start shift'));
        await Future<void>.delayed(const Duration(milliseconds: 50));
      });
      await tester.pumpAndSettle();
      expect(f.onDuty, true);
      expect(f.vehicleId, 1);
      expect(find.text('NEXT STOP · PICK UP'), findsOneWidget);
      expect(find.text('Riley Rider'), findsOneWidget);

      for (final label in ["Start · I'm on my way", "I'm here", 'Customer is on board', 'Ride complete']) {
        expect(find.widgetWithText(FilledButton, label), findsOneWidget, reason: label);
        await tester.ensureVisible(find.widgetWithText(FilledButton, label)); // the card can be taller than the test screen
        await tester.pumpAndSettle();
        await tester.runAsync(() async {
          await tester.tap(find.widgetWithText(FilledButton, label));
          await Future<void>.delayed(const Duration(milliseconds: 50));
        });
        await tester.pumpAndSettle();
      }
      expect(f.rides.first['status'], 'completed');
      expect(find.text('Morgan Lee'), findsOneWidget, reason: 'on to the next stop');

      // Rides tab: my run stacked in order, then the waiting ones with tick boxes.
      await tester.tap(find.text('Rides'));
      await tester.pumpAndSettle();
      expect(find.textContaining('Your run ('), findsOneWidget);
      expect(find.textContaining('Waiting for a driver ('), findsOneWidget);
      final sam = find.text('Sam Ortiz');
      await tester.scrollUntilVisible(sam, 200, scrollable: find.byType(Scrollable).first);
      expect(sam, findsOneWidget);
      // Tick Sam and take the picked rides together.
      await tester.tap(find.descendant(of: find.ancestor(of: sam, matching: find.byType(Card)), matching: find.byType(Checkbox)));
      await tester.pumpAndSettle();
      expect(find.text('Take 1 ride'), findsOneWidget);
      await tester.runAsync(() async {
        tester.widget<ButtonStyleButton>(find.ancestor(of: find.text('Take 1 ride'), matching: find.byWidgetPredicate((w) => w is ButtonStyleButton))).onPressed!();
        await Future<void>.delayed(const Duration(milliseconds: 200));
      });
      await tester.pumpAndSettle();
      expect(f.rides.firstWhere((r) => r['customer_name'] == 'Sam Ortiz')['driver_id'], isNotNull, reason: 'taken by the driver');
      expect(find.text('Take 1 ride'), findsNothing);
      d.dispose();
    });
  });

  group('driver extras (1.8)', () {
    testWidgets('today’s message, my achievements, and something left in the van', (tester) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 2.6;
      addTearDown(tester.view.reset);
      final f = FakeShuttle()..signedIn = true;
      f.todayNotice = {'kind': 'late', 'minutes': 20, 'note': 'Snow on the roads.', 'note_es': ''};
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      final d = Driver(api: Api(client: f.client), store: store);
      await tester.pumpWidget(TurasDriverApp(driver: d));
      await tester.runAsync(d.start);
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      expect(find.text('⏳ Customers were told the shuttle is running about 20 minutes late'), findsOneWidget);
      expect(find.text('Snow on the roads.'), findsOneWidget);

      await tester.tap(find.text('Me'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      final list = find.byType(Scrollable).first;
      await tester.scrollUntilVisible(find.text('🏆 My achievements'), 300, scrollable: list);
      await tester.pumpAndSettle();
      expect(find.text('184'), findsOneWidget);
      expect(find.text('1,342'), findsOneWidget);
      expect(find.text('Next: 250 rides (184)'), findsOneWidget);

      await tester.scrollUntilVisible(find.text('Something left in the van'), 300, scrollable: list);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Something left in the van'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, 'Save').last);
      await tester.pumpAndSettle();
      expect(find.text('Say what it is.'), findsOneWidget);
      await tester.enterText(find.widgetWithText(TextField, 'What is it?'), 'A black umbrella');
      await tester.runAsync(() async {
        await tester.tap(find.widgetWithText(FilledButton, 'Save').last);
        await Future<void>.delayed(const Duration(milliseconds: 80));
      });
      await tester.pumpAndSettle();
      expect(f.lostSent.single['what'], 'A black umbrella');
      expect(f.lostSent.single['text_customer'], false, reason: 'no ride picked: nobody to text');
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      expect(find.text('A black umbrella'), findsOneWidget);
      d.dispose();
    });
  });

  group('driver extras (1.9)', () {
    testWidgets('team goal on Today, thank-yous on Me', (tester) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 2.6;
      addTearDown(tester.view.reset);
      final f = FakeShuttle()..signedIn = true;
      f.teamGoal = 300;
      f.thanksOn = true;
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      final d = Driver(api: Api(client: f.client), store: store);
      await tester.pumpWidget(TurasDriverApp(driver: d));
      await tester.runAsync(d.start);
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      expect(find.text('🎯 Team goal this week'), findsOneWidget);
      expect(find.text('212 / 300'), findsOneWidget);
      expect(find.text('88 rides to go · 3 days left'), findsOneWidget);

      await tester.tap(find.text('Me'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      final list = find.byType(Scrollable).first;
      await tester.scrollUntilVisible(find.text('💬 Thank-yous'), 300, scrollable: list);
      await tester.pumpAndSettle();
      expect(find.text('“So friendly and on time. Thank you!”'), findsOneWidget);
      d.dispose();
    });
  });

  group('notes for drivers (1.10)', () {
    testWidgets('a manager message, a van note and a break reminder; Got it clears them', (tester) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 2.6;
      addTearDown(tester.view.reset);
      final f = FakeShuttle(onDuty: true)..signedIn = true;
      f.teamMessages = [{'id': 4, 'body': 'Lot B is closed today. Use the side gate.', 'by': 'Mia Lopez', 'at': DateTime.now().toUtc().toIso8601String()}];
      f.handoff = {'vehicle_id': 1, 'vehicle': 'Van 1', 'note': 'Low on gas.', 'by': 'Sam Ortiz', 'at': DateTime.now().toUtc().toIso8601String()};
      f.breakDueHours = 4;
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      final d = Driver(api: Api(client: f.client), store: store);
      await tester.pumpWidget(TurasDriverApp(driver: d));
      await tester.runAsync(d.start);
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      expect(find.text('Lot B is closed today. Use the side gate.'), findsOneWidget);
      expect(find.text('Low on gas.'), findsOneWidget);
      expect(find.text('☕ Time for a break?'), findsOneWidget);

      await tester.tap(find.text('👍 Got it').first);
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      expect(find.text('Lot B is closed today. Use the side gate.'), findsNothing);
      expect(f.teamMessages, isEmpty);

      await tester.scrollUntilVisible(find.text('Note for the next driver'), 300, scrollable: find.byType(Scrollable).first);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Note for the next driver'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).last, 'Car seat in the back.');
      await tester.tap(find.text('Save'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      expect(f.handoffSaved, 'Car seat in the back.');
      d.dispose();
    });
  });

  group('managers and advisors', () {
    Future<(FakeShuttle, Driver)> signedIn(WidgetTester tester, String role, {bool parts = false}) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 2.6;
      addTearDown(tester.view.reset);
      final f = FakeShuttle(role: role, parts: parts)..signedIn = true;
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      final d = Driver(api: Api(client: f.client), store: store);
      await tester.pumpWidget(TurasDriverApp(driver: d));
      await tester.runAsync(d.start);
      await tester.pumpAndSettle();
      return (f, d);
    }

    testWidgets('a manager signs in: can drive, and has the Desk', (tester) async {
      final (f, d) = await signedIn(tester, 'admin');
      expect(find.text('This app is for drivers'), findsNothing);
      for (final tab in ['Today', 'Rides', 'Team', 'Desk', 'Me']) {
        expect(find.text(tab), findsWidgets, reason: tab);
      }
      expect(find.text('Start your shift'), findsOneWidget, reason: 'managers can drive too');

      await tester.tap(find.text('Desk'));
      await tester.pumpAndSettle();
      expect(find.text('Full manager site'), findsOneWidget);
      expect(find.text('WAITING FOR A DRIVER (1)'), findsOneWidget);
      expect(find.text('Sam Ortiz'), findsOneWidget);

      // Give the waiting ride to a driver.
      await tester.tap(find.widgetWithText(FilledButton, 'Assign'));
      await tester.pumpAndSettle();
      expect(find.text('Who drives Sam Ortiz?'), findsOneWidget);
      await tester.runAsync(() async {
        await tester.tap(find.text('Sam Wheels'));
        await Future<void>.delayed(const Duration(milliseconds: 50));
      });
      await tester.pumpAndSettle();
      expect(f.rides.firstWhere((r) => r['id'] == 13)['driver_id'], 8);
      expect(f.calls, contains('PATCH /pinevalley/api/rides/13'));
      expect(find.text('WAITING FOR A DRIVER (0)'), findsOneWidget);
      d.dispose();
    });

    testWidgets('Team: the other drivers on shift and the base, each with a call button', (tester) async {
      final (f, d) = await signedIn(tester, 'driver');
      await tester.tap(find.text('Team'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      expect(f.calls, contains('GET /pinevalley/api/driver/team'));
      expect(find.text('Sam Wheels · Shuttle 2'), findsOneWidget);
      expect(find.textContaining('On the way to a pick up'), findsOneWidget);
      expect(find.text('Dana Driver · Shuttle 1'), findsNothing, reason: 'not yourself');
      expect(find.text('The dealership’s line'), findsOneWidget);
      expect(find.byTooltip('Call Sam'), findsOneWidget);
      expect(find.byTooltip('Call Pine Valley Auto'), findsOneWidget);
      expect(find.text('2 on shift'), findsOneWidget);
      d.dispose();
    });

    testWidgets('parts runs: a banner on Today when parts stops are out with the driver', (tester) async {
      final (f, d) = await signedIn(tester, 'driver', parts: true);
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      expect(f.calls, contains('GET /pinevalley/api/parts/driver/summary'));
      expect(find.text('Parts run'), findsOneWidget);
      expect(find.text('2 stops to deliver'), findsOneWidget);
      d.dispose();
    });

    testWidgets('no parts runs: no banner, and the app doesn’t ask', (tester) async {
      final (f, d) = await signedIn(tester, 'driver');
      expect(find.text('Parts run'), findsNothing);
      expect(f.calls, isNot(contains('GET /pinevalley/api/parts/driver/summary')));
      d.dispose();
    });

    testWidgets('a service advisor gets the Desk, not the driving screens', (tester) async {
      final (_, d) = await signedIn(tester, 'advisor');
      expect(find.text('Today'), findsNothing);
      expect(find.text('Team'), findsNothing);
      expect(find.text('Desk'), findsWidgets);
      expect(find.text('Full advisor desk'), findsOneWidget);
      expect(find.text('Start your shift'), findsNothing);
      d.dispose();
    });
  });

  testWidgets('booking a ride from the Desk', (tester) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 2.6;
    addTearDown(tester.view.reset);
    final f = FakeShuttle(role: 'admin')..signedIn = true;
    final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
    final d = Driver(api: Api(client: f.client), store: store);
    await tester.pumpWidget(TurasDriverApp(driver: d, startTab: 3));
    await tester.runAsync(d.start);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Book a ride'));
    await tester.pumpAndSettle();
    expect(find.text('Bring the customer to the dealership.'), findsOneWidget);
    final form = find.descendant(of: find.byType(BookScreen), matching: find.byType(Scrollable)).first;

    // Nothing filled in: it says what's missing.
    await tester.scrollUntilVisible(find.widgetWithText(FilledButton, 'Book the ride'), 300, scrollable: form);
    await tester.tap(find.widgetWithText(FilledButton, 'Book the ride'));
    await tester.pumpAndSettle();
    expect(find.text('Enter the customer’s name.'), findsOneWidget);

    await tester.scrollUntilVisible(find.widgetWithText(TextField, 'Name *'), -300, scrollable: form);
    await tester.enterText(find.widgetWithText(TextField, 'Name *'), 'Jo Newman');
    await tester.enterText(find.widgetWithText(TextField, 'Mobile phone'), '555 010 3000');
    await tester.runAsync(() async {
      await tester.enterText(find.widgetWithText(TextField, 'Address *'), '1520 Pearl');
      await Future<void>.delayed(const Duration(milliseconds: 600));
    });
    await tester.pumpAndSettle();
    await tester.tap(find.text('1520 Pearl Street, Boulder, CO 80302'));
    await tester.pumpAndSettle();
    expect(find.text('Found on the map ✓'), findsOneWidget);
    await tester.tap(find.text('In 30 min'));
    await tester.scrollUntilVisible(find.byIcon(Icons.add_rounded).last, 200, scrollable: form);
    await tester.tap(find.byIcon(Icons.add_rounded).last);
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(find.widgetWithText(FilledButton, 'Book the ride'), 300, scrollable: form);
    await tester.runAsync(() async {
      await tester.tap(find.widgetWithText(FilledButton, 'Book the ride'));
      await Future<void>.delayed(const Duration(milliseconds: 100));
    });
    await tester.pumpAndSettle();
    final booked = f.rides.last;
    expect(booked['customer_name'], 'Jo Newman');
    expect(booked['customer_phone'], '555 010 3000');
    expect(booked['address'], '1520 Pearl Street, Boulder, CO 80302');
    expect([booked['lat'], booked['lng'], booked['passengers'], booked['type']], [40.019, -105.274, 2, 'pickup']);
    final when = DateTime.parse(booked['scheduled_at'] as String).difference(DateTime.now()).inMinutes;
    expect(when, inInclusiveRange(28, 30));
    expect(find.text('Booked'), findsOneWidget);
    expect(find.text('Text them the tracking link'), findsOneWidget);
    d.dispose();
  });

  group('no signal', () {
    test('taps are saved, shown done, kept on the phone, and sent in order when the signal is back', () async {
      final f = FakeShuttle(onDuty: true)..signedIn = true;
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      final local = MemoryLocal();
      final d = Driver(api: Api(client: f.client), store: store, local: local);
      await d.start();
      final riley = d.rides.mine(7).first;
      f.offline = true;
      expect(await d.rideStatus(riley, 'en_route'), contains('No signal: saved'));
      expect(await d.rideArrived(d.rides.mine(7).first), contains('saved'));
      expect(d.outbox.items.map((p) => p.label), ['Riley: On the way', 'Riley: I’m here']);
      final now = d.rides.mine(7).first;
      expect([now.status, now.arrivedAt != null], ['en_route', true], reason: 'shown done straight away');
      expect(f.rides.first['status'], 'assigned', reason: 'the shuttle hasn’t heard yet');
      d.dispose();

      // The phone restarts, still with no signal: the run and the saved taps are still there.
      final again = Driver(api: Api(client: f.client), store: store, local: local);
      await again.start();
      expect(again.phase, Phase.ready);
      expect(again.offline, isTrue);
      expect(again.savedCopyFrom, isNotNull);
      expect(again.rides.mine(7).first.status, 'en_route');
      expect(again.outbox.items.length, 2);

      // Signal back: sent in order, and the shuttle's version takes over.
      f.offline = false;
      await again.refresh(quiet: true);
      expect(again.outbox.items, isEmpty);
      expect(again.justSent, 2);
      expect(f.rides.first['status'], 'en_route');
      expect(f.rides.first['arrived_at'], isNotNull);
      expect(again.offline, isFalse);
      again.dispose();
    });

    test('a saved tap the shuttle turns down is dropped and the driver is told', () async {
      final f = FakeShuttle(onDuty: true)..signedIn = true;
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      final d = Driver(api: Api(client: f.client), store: store, local: MemoryLocal());
      await d.start();
      f.offline = true;
      await d.rideStatus(d.rides.mine(7)[1], 'en_route');
      f.rides[1]['status'] = 'cancelled'; // the desk cancelled Morgan meanwhile
      f.offline = false;
      await d.refresh(quiet: true);
      expect(d.outbox.items, isEmpty);
      expect(d.notSent.single, contains('Morgan: On the way: That ride was cancelled.'));
      expect(d.rides.rides.any((r) => r.customerName == 'Morgan Lee'), isFalse);
      d.dispose();
    });
  });

  group('parts and shifts in the app', () {
    Future<(FakeShuttle, Driver)> signedIn(WidgetTester tester, {bool parts = true, Set<String> off = const {}}) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 2.6;
      addTearDown(tester.view.reset);
      final f = FakeShuttle(onDuty: true, parts: parts)..signedIn = true..off.addAll(off);
      final store = MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
      final d = Driver(api: Api(client: f.client), store: store, local: MemoryLocal());
      await tester.pumpWidget(TurasDriverApp(driver: d));
      await tester.runAsync(d.start);
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      return (f, d);
    }

    Future<void> tapAsync(WidgetTester tester, Finder f) async {
      await tester.ensureVisible(f);
      await tester.pumpAndSettle();
      await tester.runAsync(() async {
        await tester.tap(f);
        await Future<void>.delayed(const Duration(milliseconds: 120));
      });
      await tester.pumpAndSettle();
    }

    testWidgets('a parts stop delivered in the app: check list, camera photo, who took it, cores', (tester) async {
      takePartsPhoto = () async => base64Decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=');
      final (f, d) = await signedIn(tester);
      await tapAsync(tester, find.widgetWithText(FilledButton, 'Open'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      expect(find.text('Parts run'), findsWidgets);
      expect(find.text('Ridgeline Collision'), findsOneWidget);
      expect(find.textContaining('About '), findsOneWidget, reason: 'arrival time');
      expect(find.text('Pick up 2 cores to bring back'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('Main St Tire & Lube'), 200, scrollable: find.byType(Scrollable).last);
      expect(find.text('Main St Tire & Lube'), findsOneWidget, reason: 'the next stop, small');
      await tester.scrollUntilVisible(find.text('Invoice 48227'), -200, scrollable: find.byType(Scrollable).last);
      // Leave one ticket on the van: only the ticked one is delivered.
      await tester.tap(find.text('Invoice 48227'));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(find.text('Delivered 1 of 2'), 100, scrollable: find.byType(Scrollable).last);
      expect(find.text('Delivered 1 of 2'), findsOneWidget);
      await tapAsync(tester, find.text('Delivered 1 of 2'));
      expect(find.text('Take a photo of the parts'), findsOneWidget);
      // Saving without a photo is caught.
      await tester.scrollUntilVisible(find.text('Save delivery'), 200, scrollable: find.byType(Scrollable).last);
      await tapAsync(tester, find.text('Save delivery'));
      expect(find.text('Take a photo of the parts first.'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('Take a photo of the parts'), -200, scrollable: find.byType(Scrollable).last);
      await tapAsync(tester, find.text('Take a photo of the parts'));
      expect(find.text('Retake'), findsOneWidget);
      expect(find.text('Marco'), findsOneWidget, reason: 'the shop’s contact, filled in');
      await tester.tap(find.byIcon(Icons.remove_rounded));
      await tester.pumpAndSettle();
      expect(find.text('1 of 2'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('Save delivery'), 200, scrollable: find.byType(Scrollable).last);
      await tapAsync(tester, find.text('Save delivery'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      final sent = f.partsSent.single;
      expect(sent['ticket_ids'], [31]);
      expect(sent['received_by'], 'Marco');
      expect(sent['cores_back'], 1);
      expect(sent['photo'], startsWith('data:image/jpeg;base64,'));
      expect(find.text('Invoice 48227'), findsOneWidget, reason: 'the ticket left on the van is still a stop');
      d.dispose();
    });

    testWidgets('a parts delivery with no signal is saved and sent later', (tester) async {
      takePartsPhoto = () async => base64Decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=');
      final (f, d) = await signedIn(tester);
      await tapAsync(tester, find.widgetWithText(FilledButton, 'Open'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      f.offline = true;
      await tester.scrollUntilVisible(find.text('Delivered · take photo'), 200, scrollable: find.byType(Scrollable).last);
      await tapAsync(tester, find.text('Delivered · take photo'));
      await tapAsync(tester, find.text('Take a photo of the parts'));
      await tester.scrollUntilVisible(find.text('Save delivery'), 200, scrollable: find.byType(Scrollable).last);
      await tapAsync(tester, find.text('Save delivery'));
      expect(find.textContaining('No signal: saved'), findsOneWidget);
      expect(find.text('Ridgeline Collision'), findsNothing, reason: 'shown as done');
      expect(f.partsSent, isEmpty);
      expect(d.outbox.items.single.label, 'Ridgeline Collision: delivered');
      f.offline = false;
      await tester.runAsync(() => d.refresh(quiet: true));
      expect(f.partsSent.single['ticket_ids'], [31, 32]);
      expect(d.outbox.items, isEmpty);
      d.dispose();
    });

    testWidgets('ending a shift: what’s still open first, then the summary', (tester) async {
      final (f, d) = await signedIn(tester);
      await tester.tap(find.text('Me'));
      await tester.pumpAndSettle();
      await tapAsync(tester, find.text('End shift'));
      expect(find.text('Still with you:'), findsOneWidget);
      expect(find.textContaining('Riley Rider · Pick up, assigned'), findsOneWidget);
      expect(find.textContaining('2 parts stops still out with you'), findsOneWidget);
      // Rides still on me: one tap hands them back (plain "End shift" is still there too).
      expect(find.widgetWithText(TextButton, 'End shift'), findsOneWidget);
      await tapAsync(tester, find.widgetWithText(FilledButton, 'Hand back and end'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      expect(f.onDuty, isFalse);
      expect(f.handedBack, isTrue);
      expect(find.text('Nice work, Dana'), findsOneWidget);
      expect(find.text('64 mi'), findsOneWidget);
      expect(find.text('7 h 40 min'), findsOneWidget);
      expect(find.textContaining('Rides done'), findsOneWidget);
      expect(find.textContaining('Parts stops'), findsOneWidget);
      d.dispose();
    });

    testWidgets('a backup call: “Can you drive the shuttle?” on Today, I can', (tester) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 2.6;
      addTearDown(tester.view.reset);
      final f = FakeShuttle(onDuty: false)..signedIn = true..backupCall = {...FakeShuttle.sampleBackupCall};
      final d = Driver(api: Api(client: f.client), store: MemoryStore()..s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123'), local: MemoryLocal());
      await tester.pumpWidget(TurasDriverApp(driver: d));
      await tester.runAsync(d.start);
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await tester.pumpAndSettle();
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      expect(find.text('Can you drive the shuttle?'), findsOneWidget);
      expect(find.textContaining('Line is long, two vans out'), findsOneWidget);
      await tapAsync(tester, find.widgetWithText(FilledButton, 'I can'));
      expect(f.backupAnswers.single, {'id': 4, 'yes': true});
      expect(find.textContaining('You’re the backup driver'), findsOneWidget);
      d.dispose();
    });

    testWidgets('My shifts: take a shift that’s up for grabs, offer one of mine, time off shows', (tester) async {
      final (f, d) = await signedIn(tester, parts: false);
      await tester.tap(find.text('Me'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      expect(find.text('UP FOR GRABS'), findsOneWidget);
      expect(find.textContaining('Eli Brooks needs someone'), findsOneWidget);
      await tapAsync(tester, find.widgetWithText(FilledButton, 'Take it'));
      expect(f.swapsTaken, [31]);
      expect(find.text('Thanks! A manager will confirm it.'), findsOneWidget);
      // Tomorrow's shift: can't make it, ask Jay.
      final tomorrow = find.ancestor(of: find.text('Tomorrow'), matching: find.byType(ListTile));
      await tapAsync(tester, find.descendant(of: tomorrow, matching: find.text('Can’t make it')));
      await tester.tap(find.text('Anyone who’s free'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Jay Okafor').last);
      await tester.pumpAndSettle();
      await tester.enterText(find.widgetWithText(TextField, 'Note (optional)'), 'Doctor');
      await tapAsync(tester, find.widgetWithText(FilledButton, 'Ask'));
      expect(f.swapsOffered.single['to_id'], 9);
      expect(f.swapsOffered.single['note'], 'Doctor');
      expect(f.swapsOffered.single['day'], DateTime.now().add(const Duration(days: 1)).toIso8601String().substring(0, 10));
      expect(find.textContaining('Offered, nobody yet'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('TIME OFF'), 200, scrollable: find.byType(Scrollable).first);
      expect(find.textContaining('Approved · “Enjoy!”'), findsOneWidget);
      d.dispose();
    });

    testWidgets('report a problem: what happened, camera photos, can’t be driven', (tester) async {
      takeProblemPhoto = () async => base64Decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=');
      final (f, d) = await signedIn(tester, parts: false);
      await tester.tap(find.text('Me'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(find.text('Report a problem'), 200, scrollable: find.byType(Scrollable).first);
      await tapAsync(tester, find.text('Report a problem'));
      expect(find.text('Which van'), findsOneWidget);
      await tapAsync(tester, find.widgetWithText(FilledButton, 'Send to managers'));
      expect(find.text('Say what happened, or add a photo.'), findsOneWidget);
      await tester.tap(find.text('Breakdown'));
      await tester.pumpAndSettle();
      await tester.enterText(find.widgetWithText(TextField, 'What happened'), 'Check engine light, lost power');
      await tapAsync(tester, find.byKey(const Key('addPhoto')));
      await tapAsync(tester, find.byKey(const Key('addPhoto')));
      await tester.tap(find.text('It can’t be driven'));
      await tester.pumpAndSettle();
      await tapAsync(tester, find.widgetWithText(FilledButton, 'Send to managers'));
      final p = f.problemsSent.single;
      expect(p['kind'], 'breakdown');
      expect(p['vehicle_id'], 1);
      expect(p['note'], 'Check engine light, lost power');
      expect((p['photos'] as List).length, 2);
      expect((p['photos'] as List).first, startsWith('data:image/jpeg;base64,'));
      expect(p['cant_drive'], true);
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      expect(find.text('Sent. The managers have it.'), findsOneWidget);
      d.dispose();
    });

    testWidgets('an accident: the steps to follow, and the other driver and police for the insurer', (tester) async {
      final (f, d) = await signedIn(tester, parts: false);
      await tester.tap(find.text('Me'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(find.text('Report a problem'), 200, scrollable: find.byType(Scrollable).first);
      await tapAsync(tester, find.text('Report a problem'));
      final list = find.descendant(of: find.byType(ReportProblemScreen), matching: find.byType(Scrollable)).first;
      Future<void> show(Finder x) => tester.scrollUntilVisible(x, 120, scrollable: list);
      expect(find.text('After an accident'), findsNothing);
      await tester.tap(find.text('Accident'));
      await tester.pumpAndSettle();
      expect(find.text('After an accident'), findsOneWidget);
      await show(find.text('Police came or were called'));
      await tester.tap(find.text('Police came or were called'));
      await tester.pumpAndSettle();
      for (final (k, v) in [('acc_police_report', 'BPD-2291'), ('acc_other_name', 'Pat Doe'), ('acc_other_insurance', 'Sample Mutual')]) {
        await show(find.byKey(Key(k)));
        await tester.enterText(find.byKey(Key(k)), v);
      }
      await show(find.widgetWithText(TextField, 'What happened'));
      await tester.enterText(find.widgetWithText(TextField, 'What happened'), 'Rear-ended at a light');
      FocusManager.instance.primaryFocus?.unfocus(); // a focused box scrolls itself back into view
      await tester.pumpAndSettle();
      await show(find.widgetWithText(FilledButton, 'Send to managers'));
      await tapAsync(tester, find.widgetWithText(FilledButton, 'Send to managers'));
      final p = f.problemsSent.single;
      expect(p['kind'], 'accident');
      final det = p['details'] as Map;
      expect(det['police_called'], true);
      expect(det['injuries'], false);
      expect(det['police_report'], 'BPD-2291');
      expect(det['other_name'], 'Pat Doe');
      expect(det['other_insurance'], 'Sample Mutual');
      expect(det.containsKey('injuries_note'), false);
      d.dispose();
    });

    testWidgets('switched off in Settings → Features: swaps and problem reports are gone, the rest stays', (tester) async {
      final (_, d) = await signedIn(tester, parts: false, off: {'swaps', 'incidents'});
      await tester.tap(find.text('Me'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      expect(find.text('My shifts'), findsOneWidget);
      expect(find.text('Time off'), findsOneWidget); // time off is still on
      expect(find.text('UP FOR GRABS'), findsNothing);
      expect(find.text('Can’t make it'), findsNothing);
      expect(find.text('Report a problem'), findsNothing);
      d.dispose();
    });

    testWidgets('driver schedule switched off: no My shifts at all', (tester) async {
      final (_, d) = await signedIn(tester, parts: false, off: {'schedule'});
      await tester.tap(find.text('Me'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      expect(find.text('My shifts'), findsNothing);
      d.dispose();
    });

    testWidgets('break and lunch: on Today while on shift, then I’m back', (tester) async {
      final (f, d) = await signedIn(tester, parts: false);
      await tester.tap(find.text('Lunch · 30 min'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      expect(f.onBreak!['kind'], 'lunch');
      expect(find.text('On lunch'), findsOneWidget);
      expect(find.text('No rides are offered to you.'), findsOneWidget);
      await tester.tap(find.widgetWithText(FilledButton, 'I’m back'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      expect(f.onBreak, isNull);
      expect(find.text('Break · 15 min'), findsOneWidget);
      d.dispose();
    });

    testWidgets('breaks switched off: no break buttons', (tester) async {
      final (_, d) = await signedIn(tester, parts: false, off: {'breaks'});
      expect(find.text('Break · 15 min'), findsNothing);
      d.dispose();
    });

    testWidgets('Me: my hours this week, my photo, and the maps app for Navigate', (tester) async {
      final (f, d) = await signedIn(tester, parts: false);
      await tester.tap(find.text('Me'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 120)));
      await tester.pumpAndSettle();
      final list = find.byType(Scrollable).first;
      await tester.scrollUntilVisible(find.text('My hours'), 200, scrollable: list);
      expect(find.text('16 h'), findsOneWidget, reason: 'this week, breaks taken out');
      expect(find.text('Your photo'), findsOneWidget);
      expect(find.text('Take a photo'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('Read stops aloud'), 200, scrollable: list);
      expect(tester.widget<SwitchListTile>(find.byType(SwitchListTile)).value, isFalse, reason: 'off unless the driver turns it on');
      await tester.scrollUntilVisible(find.text('Directions'), 200, scrollable: list);
      tester.widget<SegmentedButton<String>>(find.byType(SegmentedButton<String>)).onSelectionChanged!({'waze'});
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 40)));
      await tester.pumpAndSettle();
      expect(NavApp.current, 'waze');
      expect(await tester.runAsync(() => d.local.read('nav_app')), 'waze', reason: 'kept on the phone');
      await d.setNavApp('google');
      expect(f.photo, isNull);
      d.dispose();
    });

    testWidgets('tip links: added and removed from Me; hidden when tips are off', (tester) async {
      final (f, d) = await signedIn(tester, parts: false);
      await tester.tap(find.text('Me'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      final list = find.byType(Scrollable).first;
      await tester.scrollUntilVisible(find.widgetWithText(OutlinedButton, 'Add'), 200, scrollable: list);
      expect(find.text('Your tip links'), findsOneWidget);
      await tester.enterText(find.widgetWithText(TextField, 'Your name on it'), '@Sam-Rivera');
      // Press the buttons themselves: the list can sit with them half under the top bar.
      tester.widget<OutlinedButton>(find.widgetWithText(OutlinedButton, 'Add')).onPressed!();
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      expect(f.tips.single['handle'], 'Sam-Rivera');
      await tester.scrollUntilVisible(find.text('@Sam-Rivera'), 200, scrollable: list);
      expect(find.text('@Sam-Rivera'), findsOneWidget);
      tester.widget<TextButton>(find.widgetWithText(TextButton, 'Remove')).onPressed!();
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      expect(f.tips, isEmpty);
      expect(find.text('@Sam-Rivera'), findsNothing);
      d.dispose();
    });

    testWidgets('Spanish: the driver switches the app to Español on Me, and it stays that way on the phone', (tester) async {
      final (_, d) = await signedIn(tester, parts: false);
      addTearDown(() => Lang.es = false);
      await tester.tap(find.text('Me'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 120)));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(find.text('Language · Idioma'), 200, scrollable: find.byType(Scrollable).first);
      await tester.runAsync(() => d.setSpanish(true));
      await tester.pumpAndSettle();
      expect(find.text('Yo'), findsOneWidget, reason: 'the Me tab in Spanish');
      expect(await tester.runAsync(() => d.local.read('lang')), 'es');
      await tester.tap(find.text('Hoy').last); // the tab (My shifts also says Hoy)
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      expect(find.textContaining('SIGUIENTE PARADA'), findsOneWidget);
      await tester.runAsync(() => d.setSpanish(false));
      await tester.pumpAndSettle();
      expect(find.text('Today'), findsOneWidget);
      d.dispose();
    });

    testWidgets('tip links: a manager turned tips off for this driver', (tester) async {
      final (f, d) = await signedIn(tester, parts: false);
      f.tipsAllowed = false;
      await tester.runAsync(() => d.refresh(quiet: true));
      await tester.tap(find.text('Me'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(find.textContaining('turned off tips for you'), 200, scrollable: find.byType(Scrollable).first);
      expect(find.widgetWithText(OutlinedButton, 'Add'), findsNothing);
      d.dispose();
    });

    testWidgets('tip links: not shown when the business has tips off', (tester) async {
      final (_, d) = await signedIn(tester, parts: false, off: {'tips'});
      await tester.tap(find.text('Me'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(find.text('Sign out'), 200, scrollable: find.byType(Scrollable).first);
      expect(find.text('Your tip links'), findsNothing);
      d.dispose();
    });

    testWidgets('fuel or charge: logged from Me while on shift', (tester) async {
      final (f, d) = await signedIn(tester, parts: false);
      await tester.tap(find.text('Me'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Log fuel or charge'));
      await tester.pumpAndSettle();
      await tester.enterText(find.widgetWithText(TextField, 'Gallons'), '14.2');
      await tester.enterText(find.widgetWithText(TextField, r'Cost ($)'), '48.30');
      await tester.enterText(find.widgetWithText(TextField, 'Odometer (optional)'), '24800');
      await tester.tap(find.widgetWithText(FilledButton, 'Save'));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      expect(f.fuelSent.single, {'kind': 'fuel', 'amount': 14.2, 'cost': 48.3, 'odometer': 24800});
      expect(find.text('Saved. It’s on the van’s record.'), findsOneWidget);
      d.dispose();
    });
    testWidgets('Today: who else is on shift, and picking a loop route', (tester) async {
      final (f, d) = await signedIn(tester, parts: false);
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      expect(find.text('Who has who'), findsOneWidget);
      expect(find.text('free now'), findsOneWidget); // Lee
      expect(find.textContaining('Dana R. (on board), Jo K. (pick up'), findsOneWidget); // Sam's customers
      expect(find.textContaining('· free about'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('Not on a loop'), 200);
      await tester.pumpAndSettle();
      expect(find.text('Loop route'), findsWidgets);
      await tester.tap(find.text('Not on a loop'));
      await tester.pumpAndSettle();
      expect(find.text('Old route · 0 stops'), findsNothing, reason: 'switched-off loops are not offered');
      await tester.tap(find.text('Campus loop · 3 stops').last);
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      expect(f.loopId, 1);
      expect(d.me!.loopId, 1);
      expect(find.text('You’re on the loop.'), findsOneWidget);
      d.dispose();
    });
  });

  group('Does the customer know you are coming', () {
    final now = DateTime.now();
    Ride ride(Map<String, dynamic> extra) => Ride.fromJson({'id': 9, 'customer_name': 'Riley Rider', 'type': 'pickup', 'status': 'en_route', 'address': '1 Main', 'driver_id': 5, ...extra});
    test('nothing sent and link never opened: call or text them', () {
      final r = customerReach(ride({}), 5, now)!;
      expect(r.ok, isFalse);
      expect(r.text, contains('Give them a call or a text'));
    });
    test('on-the-way text sent, or link opened: all good', () {
      expect(customerReach(ride({'reach': {'text': 'sent', 'text_event': 'en_route', 'text_at': now.toUtc().toIso8601String()}}), 5, now)!.text, contains("you're on the way"));
      expect(customerReach(ride({'reach': {'link_seen_at': now.subtract(const Duration(minutes: 3)).toUtc().toIso8601String()}}), 5, now)!.text, contains('3 min ago'));
    });
    test('here: only an arrived text or a look at the link since counts', () {
      final at = now.subtract(const Duration(minutes: 4)).toUtc().toIso8601String();
      final old = now.subtract(const Duration(minutes: 20)).toUtc().toIso8601String();
      expect(customerReach(ride({'arrived_at': at, 'reach': {'text': 'sent', 'text_event': 'en_route', 'link_seen_at': old}}), 5, now)!.ok, isFalse);
      expect(customerReach(ride({'arrived_at': at, 'reach': {'text': 'sent', 'text_event': 'arrived'}}), 5, now)!.ok, isTrue);
      expect(customerReach(ride({'arrived_at': at, 'customer_reply': 'coming'}), 5, now), isNull);
    });
    test('someone else\'s ride shows nothing', () => expect(customerReach(ride({}), 6, now), isNull));
  });
}
