// A pretend shuttle for the screenshot demo (flutter build web --dart-define=DEMO=true).
// Made-up business, driver and customers. The tests use test/fake_server.dart (the same idea).
import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'api.dart';
import 'store.dart';

class FakeShuttle {
  FakeShuttle({this.onDuty = false, this.role = 'driver', this.parts = false, this.checklistOn = false});
  /// The last shift ended with "Hand back and end".
  bool handedBack = false;
  /// The manager turned on the pre-shift checklist.
  bool checklistOn;
  final List<Map<String, dynamic>> checksSent = [];
  // Crew: what the driver sent, and a backup call / an offered shift the fake shuttle has waiting.
  final List<Map<String, dynamic>> timeOffSent = [];
  final List<Map<String, dynamic>> swapsOffered = [];
  final List<int> swapsTaken = [];
  final List<Map<String, dynamic>> backupAnswers = [];
  final List<Map<String, dynamic>> problemsSent = [];
  final List<Map<String, dynamic>> ridePhotos = [];
  final List<Map<String, dynamic>> fuelSent = [];
  final List<Map<String, dynamic>> lostSent = []; // things left in the van
  Map<String, dynamic>? todayNotice; // what customers were told today (snow, running late)
  int teamGoal = 0; // rides a week for the whole team; 0: off
  bool thanksOn = false; // kind customer comments go to the driver
  List<Map<String, dynamic>> teamMessages = []; // messages from the manager not yet read
  Map<String, dynamic>? handoff; // a note left in this van by the last driver
  String? handoffSaved; // what this driver left for the next one
  num breakDueHours = 0; // a break reminder is showing
  int? loopId; // the loop route the driver picked
  /// The driver's tip apps, as the shuttle keeps them.
  final List<Map<String, dynamic>> tips = [];
  bool tipsAllowed = true; // a manager can turn tips off for this driver
  /// The driver's photo, as the shuttle keeps it (null: none).
  String? photo;
  Map<String, dynamic>? backupCall;
  static const sampleBackupCall = {'id': 4, 'by': 'Ann', 'note': 'Line is long, two vans out', 'answer': null};
  bool swapsNeedOk = true;
  bool parts; // the business has parts runs (a parts stop is out with Dana)
  /// Features the business switched off in Settings → Features.
  final Set<String> off = {};
  bool onDuty;
  /// On a break: {'kind': 'break'|'lunch', 'at': iso, 'back': iso}.
  Map<String, dynamic>? onBreak;
  String role; // driver | admin | advisor
  int? vehicleId;
  bool signedIn = false;
  final List<String> calls = [];
  final List<Map<String, dynamic>> locations = [];
  Map<String, dynamic>? offer;
  Map<String, dynamic> latestApp = {'build': 0}; // what /api/app/latest says
  /// No signal: every call fails as if the phone couldn't reach the shuttle.
  bool offline = false;
  /// Parts deliveries and "couldn't deliver" the driver sent.
  final List<Map<String, dynamic>> partsSent = [];
  late final List<Map<String, dynamic>> partsStops = [
    {'shop': {'id': 3, 'name': 'Ridgeline Collision', 'address': '4180 Arapahoe Ave', 'lat': 40.03, 'lng': -105.25, 'phone': '(555) 010-3300', 'contact': 'Marco', 'hours': '7:30–4:30', 'notes': 'Back door, ring bell'},
      'tickets': [{'id': 31, 'invoice': '48213', 'boxes': 2, 'cores': 2}, {'id': 32, 'invoice': '48227', 'boxes': 1, 'note': 'bumper cover, long box', 'cores': 0}],
      'cores': 2, 'hot': false, 'help': false, 'signature': 'off', 'eta': now.add(const Duration(minutes: 12)).toUtc().toIso8601String()},
    {'shop': {'id': 4, 'name': 'Main St Tire & Lube', 'address': '1500 Pearl St', 'lat': 40.02, 'lng': -105.27},
      'tickets': [{'id': 33, 'invoice': '48219', 'boxes': 4, 'cores': 1}], 'cores': 1, 'hot': false, 'help': false, 'signature': 'ask', 'eta': now.add(const Duration(minutes: 26)).toUtc().toIso8601String()},
  ];
  final now = DateTime.now();

  late final List<Map<String, dynamic>> rides = [
    _ride(11, 'Riley Rider', 'pickup', 'assigned', '1520 Pearl St', driver: 7, inMin: 10, phone: '(555) 010-2000', notes: 'Silver Camry, by the side door'),
    _ride(12, 'Morgan Lee', 'dropoff', 'assigned', '88 Canyon Blvd', driver: 7, inMin: 35),
    _ride(13, 'Sam Ortiz', 'pickup', 'requested', '410 Baseline Rd', inMin: 20, urgent: true),
  ];

  Map<String, dynamic> _ride(int id, String name, String type, String status, String address,
          {int? driver, int inMin = 0, String? phone, String? notes, bool urgent = false}) =>
      {
        'id': id, 'customer_name': name, 'type': type, 'status': status, 'address': address, 'lat': 40.01, 'lng': -105.27,
        'scheduled_at': now.add(Duration(minutes: inMin)).toUtc().toIso8601String(), 'passengers': 1,
        'priority': urgent ? 'urgent' : 'normal', 'urgent_reason': urgent ? 'Flight at 3:10' : null, 'notes': notes,
        'driver_id': driver, 'driver_name': driver == null ? null : 'Dana Driver', 'arrived_at': null,
        'customer_phone': phone, 'distance_mi': 1.4,
      };

  late final MockClient client = MockClient((req) async {
    final path = req.url.path;
    if (offline) throw http.ClientException('No signal');
    calls.add('${req.method} $path');
    Map<String, dynamic> body() => req.body.isEmpty ? {} : jsonDecode(req.body) as Map<String, dynamic>;
    http.Response json(Object o, [int status = 200, Map<String, String> headers = const {}]) =>
        http.Response(jsonEncode(o), status, headers: {'content-type': 'application/json', ...headers});

    if (path == '/api/app/latest') return json(latestApp);
    if (path == '/api/frontdoor/signin') {
      final b = body();
      if (b['email'] == 'dana@drivers.test' && b['password'] == 'drive-pass-1') {
        return json({'go': 'https://turaslubtha.com/pinevalley/auth/handoff?t=PASS'});
      }
      if (b['email'] == 'two@drivers.test') {
        return json({'choose': [
          {'name': 'Pine Valley Auto', 'url': 'https://turaslubtha.com/pinevalley/auth/handoff?t=A'},
          {'name': 'Lakeside Hotel', 'url': 'https://turaslubtha.com/lakeside/auth/handoff?t=B'},
        ]});
      }
      return json({'error': 'Email or password is incorrect.'}, 401);
    }
    if (path.endsWith('/auth/handoff')) {
      signedIn = true;
      return http.Response('', 302, headers: {'location': '/pinevalley/', 'set-cookie': 'sid=SECRET123; HttpOnly; SameSite=Lax; Path=/pinevalley; Max-Age=1209600; Secure'});
    }
    if (!path.startsWith('/pinevalley/') && !path.startsWith('/lakeside/')) return json({'error': 'Not found.'}, 404);
    if (req.headers['Cookie'] != 'sid=SECRET123' || !signedIn) return path.endsWith('/api/me') ? json({'user': null, 'settings': {}}) : json({'error': 'Please sign in.'}, 401);
    final api = path.substring(path.indexOf('/api/'));

    if (api == '/api/me') {
      return json({
        'user': {
          'id': 7, 'name': role == 'admin' ? 'Mia Manager' : role == 'advisor' ? 'Ava Advisor' : 'Dana Driver', 'role': role, 'roles': [role],
          // A manager can do everything; an advisor books and assigns; a driver drives.
          'can': role == 'admin' ? ['admin', 'advisor', 'driver'] : [role],
          'home': '/$role', 'on_duty': onDuty, 'vehicle_id': vehicleId, 'on_break': onDuty ? onBreak : null, 'tips': tips, 'tips_allowed': tipsAllowed, 'photo_url': photo == null ? null : '/api/users/7/photo?v=1', 'loop_id': loopId,
        },
        'settings': {'dealer_name': 'Pine Valley Auto', 'place': 'dealership', 'dealer_lat': '40.02', 'dealer_lng': '-105.24', 'dealer_address': '2465 48th Ct', 'arrive_wait_min': '5', 'phone_calls': 'mine', 'phone_texts': 'mine', 'can_call': true, 'can_text': true, 'features': {'parts': parts, for (final k in off) k: false}},
      });
    }
    if (api == '/api/me/photo') {
      photo = req.method == 'DELETE' ? null : '${body()['image']}'.substring(0, 30);
      return json({'user': {}});
    }
    if (api == '/api/driver/today-note') return json({'notice': todayNotice, 'forecast': null});
    if (api == '/api/driver/notes') return json({'messages': teamMessages, 'handoff': handoff, 'break_due': breakDueHours > 0 ? {'hours': breakDueHours} : null});
    if (api.startsWith('/api/driver/notes/') && api.endsWith('/seen')) {
      final id = int.tryParse(api.split('/')[4]);
      teamMessages.removeWhere((m) => m['id'] == id);
      return json({'ok': true});
    }
    if (api == '/api/driver/handoff/seen') {
      handoff = null;
      return json({'ok': true});
    }
    if (api == '/api/driver/handoff' && req.method == 'POST') {
      final b = body();
      handoffSaved = '${b['note'] ?? ''}'.trim();
      return json({'ok': true, 'note': handoffSaved!.isEmpty ? null : handoffSaved});
    }
    if (api == '/api/team-goal') return json({'team_goal': teamGoal == 0 ? null : {'goal': teamGoal, 'done': 212, 'week_start': '2027-01-11', 'days_left': 3, 'hit': 212 >= teamGoal}});
    if (api == '/api/driver/thanks') {
      return json({'on': thanksOn, 'thanks': thanksOn ? [{'stars': 5, 'comment': 'So friendly and on time. Thank you!', 'customer': 'Rosa', 'at': now.subtract(const Duration(hours: 3)).toUtc().toIso8601String(), 'lang': 'en', 'new': true}] : []});
    }
    if (api == '/api/driver/achievements') {
      const names = [['first', '🚐', 'First ride', 'Finish your first ride', true], ['rides10', '🔟', '10 rides', 'Finish 10 rides', true], ['rides50', '⭐', '50 rides', 'Finish 50 rides', true],
        ['rides100', '💯', '100 rides', 'Finish 100 rides', true], ['rides250', '🌟', '250 rides', 'Finish 250 rides', false], ['miles1000', '🗺️', '1,000 miles', 'Drive 1,000 miles on shift', true],
        ['streak5', '🔥', 'On a roll', 'Drive 5 days in a row', true], ['night', '🌙', 'Night owl', 'Finish 10 rides after 8 PM', false]];
      return json({
        'stats': {'rides': 184, 'pickups': 97, 'dropoffs': 87, 'people': 231, 'miles': 1342, 'days': 41, 'best_day': 14, 'best_streak': 6, 'early': 4, 'late': 2, 'spanish': 12},
        'badges': [for (final b in names) {'key': b[0], 'emoji': b[1], 'name': b[2], 'how': b[3], 'earned': b[4], 'new': false}],
        'next': [{'what': 'rides', 'have': 184, 'goal': 250}, {'what': 'people', 'have': 231, 'goal': 1000}, {'what': 'miles', 'have': 1342, 'goal': 5000}],
      });
    }
    if (api == '/api/lost/rides') return json({'rides': [{'id': 31, 'customer': 'Sam', 'type': 'dropoff', 'at': now.subtract(const Duration(hours: 1)).toUtc().toIso8601String()}], 'texting': true});
    if (api == '/api/lost' && req.method == 'POST') {
      final b = body();
      if ('${b['what'] ?? ''}'.trim().length < 2) return json({'error': 'Say what it is.'}, 400);
      lostSent.add(b);
      return json({'item': {'id': lostSent.length, 'what': b['what'], 'status': 'waiting', 'texted': b['text_customer'] == true, 'ride': null}, 'texted': b['text_customer'] == true}, 201);
    }
    if (api == '/api/lost') {
      return json({'items': [for (final (i, b) in lostSent.indexed) {'id': i + 1, 'what': b['what'], 'status': 'waiting', 'texted': b['text_customer'] == true, 'ride': b['ride_id'] == null ? null : {'customer': 'Sam'}}]});
    }
    if (api == '/api/driver/hours') {
      final mon = DateTime(now.year, now.month, now.day).subtract(Duration(days: now.weekday - 1));
      String d(int i) => mon.add(Duration(days: i)).toIso8601String().substring(0, 10);
      return json({
        'week': d(0), 'prev': d(-7), 'next': d(7), 'today': DateTime(now.year, now.month, now.day).toIso8601String().substring(0, 10),
        'days': [for (var i = 0; i < 7; i++) i < 2 ? {'day': d(i), 'in': '07:30', 'out': '16:00', 'paid_min': 480, 'break_min': 30, 'planned': '07:30–16:00'} : {'day': d(i), 'in': null, 'out': null, 'paid_min': 0, 'break_min': 0, 'planned': i < 5 ? '07:30–16:00' : null}],
        'totals': {'paid_min': 960},
      });
    }
    if (api == '/api/me/tips' && req.method == 'POST') {
      final b = body();
      final h = '${b['handle'] ?? ''}'.replaceFirst(RegExp(r'^[@$]'), '');
      if (h.length < 3) return json({'error': 'Enter your name on that app.'}, 400);
      tips.removeWhere((t) => t['service'] == b['service']);
      tips.add({'service': b['service'], 'service_name': b['service'] == 'cashapp' ? 'Cash App' : 'Venmo', 'handle': h, 'show': b['service'] == 'cashapp' ? '\$$h' : '@$h', 'url': 'https://venmo.com/u/$h'});
      return json({'user': {'tips': tips}});
    }
    if (api.startsWith('/api/me/tips/') && req.method == 'DELETE') {
      tips.removeWhere((t) => t['service'] == api.split('/').last);
      return json({'user': {'tips': tips}});
    }
    if (api == '/api/logout') {
      signedIn = false;
      return json({'ok': true});
    }
    if (api == '/api/vehicles') {
      return json({'vehicles': [
        {'id': 1, 'name': 'Shuttle 1', 'status': 'available', 'use': 'shuttle', 'seats': 7},
        {'id': 2, 'name': 'Loaner Civic', 'status': 'available', 'use': 'loaner'},
      ]});
    }
    if (api == '/api/driver/shift') {
      final b = body();
      onDuty = b['on_duty'] == true;
      if (!onDuty) handedBack = b['hand_back'] == true;
      vehicleId = onDuty ? b['vehicle_id'] as int? : null;
      if (!onDuty) onBreak = null;
      return json({'ok': true});
    }
    if (api == '/api/driver/break') {
      final b = body();
      final n = DateTime.now();
      onBreak = {'kind': b['kind'], 'at': n.toIso8601String(), 'back': n.add(Duration(minutes: (b['minutes'] as num).toInt())).toIso8601String()};
      return json({'ok': true});
    }
    if (api == '/api/driver/fuel') {
      fuelSent.add(body());
      return json({'entry': {'id': fuelSent.length}}, 201);
    }
    if (api == '/api/driver/break/end') {
      onBreak = null;
      return json({'ok': true});
    }
    if (api == '/api/driver/checklist' && req.method == 'GET') {
      return json({'on': checklistOn, 'items': ['Tires look OK', 'Lights and signals work', 'Clean inside', 'Fuel or charge is OK', 'No new damage'], 'done_today': checksSent.isNotEmpty});
    }
    if (api == '/api/driver/checklist') {
      checksSent.add(body());
      return json({'ok': true}, 201);
    }
    if (api == '/api/driver/schedule') {
      String day(int n) => now.add(Duration(days: n)).toIso8601String().substring(0, 10);
      return json({'today': day(0), 'shifts': [
        {'day': day(0), 'start': '07:30', 'end': '16:00', 'vehicle_id': 1, 'vehicle_name': 'Shuttle 1', 'note': ''},
        {'day': day(1), 'start': '07:30', 'end': '16:00', 'vehicle_id': 1, 'vehicle_name': 'Shuttle 1', 'note': ''},
        {'day': day(2), 'start': '09:00', 'end': '17:30', 'vehicle_id': null, 'vehicle_name': null, 'note': 'Parts run at 10:30'},
        {'day': day(4), 'start': '07:30', 'end': '16:00', 'vehicle_id': 1, 'vehicle_name': 'Shuttle 1', 'note': ''},
      ]});
    }
    if (api == '/api/driver/requests') {
      String day(int n) => now.add(Duration(days: n)).toIso8601String().substring(0, 10);
      return json({
        'time_off_on': !off.contains('timeoff'),
        'swaps_on': !off.contains('swaps'),
        'time_off': [
          for (final (i, t) in timeOffSent.indexed) {'id': 10 + i, 'from': t['from'], 'to': t['to'], 'note': t['note'] ?? '', 'status': 'pending', 'answer': ''},
          {'id': 2, 'from': day(9), 'to': day(10), 'note': '', 'status': 'approved', 'answer': 'Enjoy!'},
        ],
        'my_swaps': [for (final (i, o) in swapsOffered.indexed) {'id': 20 + i, 'day': o['day'], 'status': 'open', 'from_name': 'Dana Driver', 'to_id': o['to_id'], 'hours': '7:30am–4pm', 'note': o['note'] ?? ''}],
        'open_swaps': [
          if (!swapsTaken.contains(31)) {'id': 31, 'day': day(3), 'status': 'open', 'from_name': 'Eli Brooks', 'to_id': null, 'hours': '9am–5:30pm', 'note': 'Dentist'},
        ],
        'taking': [],
        'swaps_need_ok': swapsNeedOk,
        'people': [{'id': 8, 'name': 'Eli Brooks'}, {'id': 9, 'name': 'Jay Okafor'}],
      });
    }
    if (api == '/api/driver/time-off') {
      timeOffSent.add(body());
      return json({'ok': true}, 201);
    }
    if (api == '/api/driver/swaps') {
      swapsOffered.add(body());
      return json({'ok': true}, 201);
    }
    final take = RegExp(r'^/api/driver/swaps/(\d+)/take$').firstMatch(api);
    if (take != null) {
      swapsTaken.add(int.parse(take.group(1)!));
      return json({'swap': {'id': int.parse(take.group(1)!), 'status': swapsNeedOk ? 'taken' : 'approved'}});
    }
    if (api == '/api/backup/mine') return json({'call': backupCall});
    final ans = RegExp(r'^/api/backup/(\d+)/answer$').firstMatch(api);
    if (ans != null) {
      final yes = body()['yes'] == true;
      backupAnswers.add({'id': int.parse(ans.group(1)!), 'yes': yes});
      if (backupCall != null) backupCall = {...backupCall!, 'answer': yes ? 'yes' : 'no'};
      return json(yes ? {'filled': true, 'you': true} : {'filled': false, 'you': false});
    }
    if (api == '/api/driver/incidents' && req.method == 'GET') {
      return json({'incidents': [
        for (final (i, p) in problemsSent.indexed) {'id': 40 + i, 'kind': p['kind'], 'kind_name': '${p['kind']}'[0].toUpperCase() + '${p['kind']}'.substring(1), 'vehicle_name': 'Shuttle 1', 'at': now.toUtc().toIso8601String(), 'status': 'open'},
      ]});
    }
    if (api.startsWith('/api/driver/rides/') && api.endsWith('/photos')) {
      ridePhotos.add({'ride': api.split('/')[4], ...body()});
      return json({'photos': [for (final (i, _) in ridePhotos.indexed) {'id': i + 1}]}, 201);
    }
    if (api == '/api/driver/incidents') {
      problemsSent.add(body());
      return json({'ok': true}, 201);
    }
    if (api == '/api/driver/location') {
      locations.add(body());
      return json({'ok': true});
    }
    if (api == '/api/rides' && req.method == 'GET') {
      final open = rides.where((r) => ['requested', 'assigned', 'en_route', 'onboard'].contains(r['status'])).toList();
      return json({'rides': open, 'queue': open.map((r) => r['id']).toList()});
    }
    if (api == '/api/offers/mine') return json({'offer': offer});
    if (api == '/api/geocode') {
      final q = req.url.queryParameters['q'] ?? '';
      return json({'results': q.toLowerCase().contains('pearl')
          ? [{'label': '1520 Pearl Street, Boulder, CO 80302', 'lat': 40.019, 'lng': -105.274}, {'label': '1520 Pearl Court, Lafayette, CO 80026', 'lat': 39.99, 'lng': -105.09}]
          : []});
    }
    if (api == '/api/advisors') return json({'advisors': [{'id': 7, 'name': 'Mia Manager'}, {'id': 9, 'name': 'Ava Advisor'}]});
    if (api == '/api/rides' && req.method == 'POST') {
      final b = body();
      if ((b['customer_name'] ?? '').toString().isEmpty) return json({'error': 'Customer name is required.'}, 400);
      final r = {...b, 'id': 20 + rides.length, 'status': 'requested', 'driver_id': null, 'track_url': 'https://turaslubtha.com/pinevalley/t/AB12CD34'};
      rides.add(r);
      return json({'ride': r, 'adjusted_to': null, 'wait_min': 0}, 201);
    }
    if (api == '/api/parts/driver/summary') {
      return parts ? json({'stops': partsStops.length, 'runs': 1, 'asks': 0}) : json({'error': 'Not found.'}, 404);
    }
    if (api == '/api/parts/driver') {
      if (!parts) return json({'error': 'Not found.'}, 404);
      return json({'on': true, 'photo': true, 'signature': 'off',
        'runs': [{'id': 1, 'name': 'North run', 'leave_at': '10:30', 'started_at': now.subtract(const Duration(minutes: 8)).toUtc().toIso8601String(), 'finished_at': null, 'loaded': 0}],
        'stops': partsStops, 'asks': [], 'fail_reasons': ['Closed', 'Nobody there to take it']});
    }
    if (api == '/api/parts/driver/deliver' || api == '/api/parts/driver/fail') {
      final b = body();
      partsSent.add({'path': api, ...b});
      final ids = (b['ticket_ids'] as List).cast<int>();
      for (final s in partsStops) {
        (s['tickets'] as List).removeWhere((t) => ids.contains((t as Map)['id']));
      }
      partsStops.removeWhere((s) => (s['tickets'] as List).isEmpty);
      return json({'ok': true, 'cores_short': 0});
    }
    if (api == '/api/driver/shift-summary') {
      final mine = rides.where((r) => r['driver_id'] == 7 && ['assigned', 'en_route', 'onboard'].contains(r['status'])).toList();
      final done = rides.where((r) => r['status'] == 'completed').length;
      return json({
        'shift': {'started_at': now.subtract(const Duration(hours: 7, minutes: 40)).toUtc().toIso8601String(), 'ended_at': onDuty ? null : DateTime.now().toUtc().toIso8601String(),
          'vehicle': 'Shuttle 1', 'miles': 64.2, 'moving_min': 212, 'minutes': 460},
        'rides': {'done': 11 + done, 'pickups': 6, 'dropoffs': 5 + done, 'people': 14, 'no_shows': 1}, 'thanks': 2,
        'open': [for (final r in mine) {'id': r['id'], 'customer_name': r['customer_name'], 'type': r['type'], 'status': r['status']}],
        'parts': parts ? {'stops': 4, 'tickets': 7, 'cores_back': 3, 'out': partsStops.length} : null,
      });
    }
    if (api == '/api/driver/team-line') {
      final soon = DateTime.now().add(const Duration(minutes: 25)).toUtc().toIso8601String();
      return json({'team': [{'name': 'Sam', 'rides': 2, 'on_break': false, 'free_at': soon, 'van': 'Shuttle 2', 'who': [
          {'customer': 'Dana R.', 'type': 'dropoff', 'status': 'onboard', 'at': soon, 'arrived': false},
          {'customer': 'Jo K.', 'type': 'pickup', 'status': 'assigned', 'at': soon, 'arrived': false}]},
        {'name': 'Lee', 'rides': 0, 'on_break': false, 'free_at': null, 'van': 'Shuttle Van', 'who': []}],
        'waiting': rides.where((r) => r['status'] == 'requested').length});
    }
    if (api == '/api/loops') {
      return json({'loops': [
        {'id': 1, 'name': 'Campus loop', 'active': true, 'stops': [{'name': 'Front door', 'lat': 40.02, 'lng': -105.24}, {'name': 'Library', 'lat': 40.01, 'lng': -105.27}, {'name': 'Hotel', 'lat': 40.03, 'lng': -105.26}]},
        {'id': 2, 'name': 'Old route', 'active': false, 'stops': []},
      ]});
    }
    if (api == '/api/loops/assign' && req.method == 'POST') {
      loopId = body()['loop_id'] as int?;
      return json({'user': {'id': 7, 'loop_id': loopId}});
    }
    if (api == '/api/driver/team') {
      final at = DateTime.now().toUtc().toIso8601String();
      return json({
        'drivers': [
          {'id': 7, 'name': 'Dana Driver', 'vehicle_name': 'Shuttle 1', 'phone': '5550101', 'lat': 40.01, 'lng': -105.27, 'at': at, 'doing': 'has_rides', 'me': true},
          {'id': 8, 'name': 'Sam Wheels', 'vehicle_name': 'Shuttle 2', 'phone': '5550102', 'lat': 40.02, 'lng': -105.25, 'at': at, 'doing': 'to_pickup', 'me': false},
        ],
        'base': {'name': 'Pine Valley Auto', 'word': 'dealership', 'phone': '5550100'},
      });
    }
    if (api == '/api/drivers') {
      return json({'drivers': [
        {'id': 7, 'name': 'Dana Driver', 'on_duty': true, 'vehicle_name': 'Shuttle 1', 'open_rides': 2, 'phone': '5550101', 'last_loc_at': DateTime.now().toUtc().toIso8601String()},
        {'id': 8, 'name': 'Sam Wheels', 'on_duty': false, 'open_rides': 0},
      ]});
    }
    final m = RegExp(r'^/api/rides/(\d+)(/arrived)?$').firstMatch(api);
    if (m != null) {
      final r = rides.firstWhere((x) => x['id'] == int.parse(m.group(1)!));
      final b = body();
      if (r['status'] == 'cancelled') return json({'error': 'That ride was cancelled.'}, 409);
      if (m.group(2) != null) {
        r['arrived_at'] = b['undo'] == true ? null : DateTime.now().toUtc().toIso8601String();
      } else {
        if (b.containsKey('driver_id')) {
          r['driver_id'] = b['driver_id'];
          r['driver_name'] = {7: 'Dana Driver', 8: 'Sam Wheels'}[b['driver_id']];
          r['status'] = b['driver_id'] == null ? 'requested' : 'assigned';
        }
        if (b['status'] != null) r['status'] = b['status'];
      }
      return json({'ride': r});
    }
    return json({'error': 'Not found.'}, 404);
  });
}

/// Keeps the session in memory instead of the phone's secure storage (tests and the demo).
class MemoryStore implements SessionStore {
  Session? s;
  String? email;
  @override
  Future<Session?> load() async => s;
  @override
  Future<void> save(Session v) async => s = v;
  @override
  Future<void> clear() async => s = null;
  @override
  Future<String?> lastEmail() async => email;
  @override
  Future<void> saveEmail(String e) async => email = e;
}
