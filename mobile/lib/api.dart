// Talking to the shuttle on turaslubtha.com.
//
// Signing in goes through the shared Turas Lúbtha sign-in: the email and password are checked
// in each business's own database, and a one-time pass signs this phone in to the driver's own
// business (turaslubtha.com/<business>). The session is kept in the phone's secure storage.
import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import 'models.dart';

/// The website every business lives under.
const String siteUrl = String.fromEnvironment('SITE_URL', defaultValue: 'https://turaslubtha.com');

class ApiError implements Exception {
  ApiError(this.message, {this.status = 0});
  final String message;
  final int status;
  bool get signedOut => status == 401;
  /// The shuttle couldn't be reached at all (no signal, or it timed out).
  bool get noSignal => status == 0;
  @override
  String toString() => message;
}

/// Where this phone is signed in: the business's address and its sign-in cookie.
class Session {
  const Session({required this.base, required this.sid});
  final String base; // e.g. https://turaslubtha.com/pinevalley
  final String sid;
  Map<String, String> toJson() => {'base': base, 'sid': sid};
  static Session? fromJson(Map<String, dynamic>? j) =>
      j == null || j['base'] == null || j['sid'] == null ? null : Session(base: j['base'] as String, sid: j['sid'] as String);
}

/// More than one business for this email: the driver picks one.
class BusinessChoice {
  const BusinessChoice(this.name, this.url);
  final String name;
  final String url;
}

class SignInResult {
  const SignInResult({this.session, this.choices = const []});
  final Session? session;
  final List<BusinessChoice> choices;
}

/// The newest driver app this PC has (from GitHub), for updating phones.
class AppRelease {
  const AppRelease({required this.build, required this.version, required this.url, this.size = 0, this.sha256});
  final int build;
  final String version;
  final String url; // full address of the .apk
  final int size;
  final String? sha256;
}

/// This app's build number (set by GitHub when it builds the app; 0 for builds made by hand).
const int appBuild = int.fromEnvironment('APP_BUILD');

/// This app's version name, e.g. 1.0.1 (set by GitHub from pubspec.yaml).
const String appVersion = String.fromEnvironment('APP_VERSION');

class Api {
  Api({http.Client? client, this.site = siteUrl}) : _http = client ?? http.Client();
  final http.Client _http;
  final String site;
  Session? session;

  static const _timeout = Duration(seconds: 20);

  /// What the newest driver app on the shuttle PC is (null if there's none yet).
  Future<AppRelease?> latestApp() async {
    final d = _check(await _send(() => _http.get(Uri.parse('$site/api/app/latest'), headers: {'Accept': 'application/json'})));
    final build = (d['build'] as num?)?.toInt() ?? 0;
    if (build <= 0 || d['url'] == null) return null;
    return AppRelease(build: build, version: '${d['version'] ?? ''}', url: Uri.parse(site).resolve(d['url'] as String).toString(),
        size: (d['size'] as num?)?.toInt() ?? 0, sha256: d['sha256'] as String?);
  }

  // ---------- signing in ----------

  /// Email + password at the shared sign-in. Either signs straight in, or lists the businesses.
  Future<SignInResult> signIn(String email, String password) async {
    final res = await _send(() => _http.post(Uri.parse('$site/api/frontdoor/signin'),
        headers: {'Content-Type': 'application/json', 'Accept': 'application/json'},
        body: jsonEncode({'email': email.trim(), 'password': password})));
    final data = _json(res);
    if (res.statusCode >= 400) throw ApiError(_errorOf(data, res.statusCode), status: res.statusCode);
    if (data['go'] is String) return SignInResult(session: await useHandoff(data['go'] as String));
    final list = (data['choose'] as List? ?? const [])
        .map((c) => BusinessChoice((c as Map)['name'] as String, c['url'] as String))
        .toList();
    if (list.isEmpty) throw ApiError('Something went wrong. Try again.');
    return SignInResult(choices: list);
  }

  /// Uses the one-time pass: the shuttle answers with its sign-in cookie and sends us on.
  Future<Session> useHandoff(String url) async {
    final uri = Uri.parse(url);
    final i = uri.path.indexOf('/auth/handoff');
    if (i < 0) throw ApiError('That sign-in link isn’t right.');
    final base = '${uri.scheme}://${uri.authority}${uri.path.substring(0, i)}';
    final req = http.Request('GET', uri)..followRedirects = false;
    final res = await _send(() async => http.Response.fromStream(await _http.send(req)));
    final location = res.headers['location'] ?? '';
    final sid = _sidFrom(res.headers['set-cookie']);
    if (sid == null || location.contains('expired')) throw ApiError('That sign-in ran out. Please sign in again.');
    final s = Session(base: base, sid: sid);
    session = s;
    return s;
  }

  static String? _sidFrom(String? setCookie) {
    if (setCookie == null) return null;
    final m = RegExp(r'(?:^|[,;\s])sid=([^;,\s]+)').firstMatch(setCookie);
    return m == null || m.group(1)!.isEmpty ? null : m.group(1);
  }

  Future<void> signOut() async {
    try {
      await post('/api/logout', {});
    } catch (_) {/* signing out anyway */}
    session = null;
  }

  // ---------- the driver's day ----------

  Future<Me> me() async {
    final d = await get('/api/me');
    if (d['user'] == null) throw ApiError('Please sign in.', status: 401);
    return Me.fromJson(d);
  }

  /// The driver's own tip apps: add one (or change the one on that app), or take one off.
  /// Each answers with the driver's tip apps as they are now.
  Future<List<TipLink>> addTip(String service, String handle) async => _tipsOf(await post('/api/me/tips', {'service': service, 'handle': handle}));
  Future<List<TipLink>> removeTip(String service) async => _tipsOf(await delete('/api/me/tips/${Uri.encodeComponent(service)}'));
  List<TipLink> _tipsOf(Map<String, dynamic> j) =>
      ((j['user'] as Map?)?['tips'] as List?)?.whereType<Map>().map((t) => TipLink.fromJson(t.cast<String, dynamic>())).toList() ?? const [];

  Future<RideList> rides() async => RideList.fromJson(await get('/api/rides?scope=open'));
  Future<List<Vehicle>> vehicles() async =>
      ((await get('/api/vehicles'))['vehicles'] as List).map((v) => Vehicle.fromJson(v as Map<String, dynamic>)).toList();
  Future<Offer?> offer() async {
    final o = (await get('/api/offers/mine'))['offer'];
    return o == null ? null : Offer.fromJson(o as Map<String, dynamic>);
  }

  Future<void> startShift(int vehicleId) => post('/api/driver/shift', {'on_duty': true, 'vehicle_id': vehicleId});
  Future<void> endShift({bool handBack = false}) => post('/api/driver/shift', {'on_duty': false, if (handBack) 'hand_back': true});
  /// On a break (or lunch) for about [minutes]: no rides are offered until I'm back.
  Future<void> startBreak(String kind, int minutes) => post('/api/driver/break', {'kind': kind, 'minutes': minutes});
  Future<void> endBreak() => post('/api/driver/break/end', {});
  /// A fill-up or charge for the van I'm driving.
  Future<void> logFuel({required String kind, double? amount, double? cost, int? odometer}) => post('/api/driver/fuel', {
        'kind': kind,
        'amount': ?amount,
        'cost': ?cost,
        'odometer': ?odometer,
      });
  /// The pre-shift checklist for a van (and whether I already did it today).
  Future<Checklist> checklist(int vehicleId) async => Checklist.fromJson(await get('/api/driver/checklist?vehicle_id=$vehicleId'));
  Future<void> sendChecklist(int vehicleId, Map<String, bool> items, {String? note, int? odometer}) => post('/api/driver/checklist', {
        'vehicle_id': vehicleId,
        'items': [for (final e in items.entries) {'item': e.key, 'ok': e.value}],
        if (note != null && note.trim().isNotEmpty) 'note': note.trim(),
        'odometer': ?odometer,
      });
  /// My shifts on the manager's schedule: today and the next two weeks.
  Future<MySchedule> mySchedule() async => MySchedule.fromJson(await get('/api/driver/schedule'));
  // ---------- crew ----------
  Future<CrewRequests> crewRequests() async => CrewRequests.fromJson(await get('/api/driver/requests'));
  Future<void> askTimeOff(String from, String to, {String? note}) => post('/api/driver/time-off', {'from': from, 'to': to, if (note != null && note.trim().isNotEmpty) 'note': note.trim()});
  Future<void> cancelTimeOff(int id) => post('/api/driver/time-off/$id/cancel', {});
  Future<void> offerShift(String day, {int? toId, String? note}) =>
      post('/api/driver/swaps', {'day': day, 'to_id': ?toId, if (note != null && note.trim().isNotEmpty) 'note': note.trim()});
  /// Take a shift someone offered. True: it's yours now; false: a manager confirms it first.
  Future<bool> takeShift(int id) async => ((await post('/api/driver/swaps/$id/take', {}))['swap'] as Map?)?['status'] == 'approved';
  Future<void> keepShift(int id) => post('/api/driver/swaps/$id/cancel', {});
  Future<BackupCall?> backupCall() async {
    final c = (await get('/api/backup/mine'))['call'];
    return c is Map<String, dynamic> ? BackupCall.fromJson(c) : null;
  }
  /// (filled, by me, who got it)
  Future<(bool, bool, String?)> answerBackup(int id, bool yes) async {
    final r = await post('/api/backup/$id/answer', {'yes': yes});
    return (r['filled'] == true, r['you'] == true, r['by']?.toString());
  }
  Future<List<Incident>> myProblems() async => ((await get('/api/driver/incidents'))['incidents'] as List? ?? const []).cast<Map<String, dynamic>>().map(Incident.fromJson).toList();
  Future<void> reportProblem({required String kind, int? vehicleId, String? note, List<String> photos = const [], bool cantDrive = false, double? lat, double? lng, Map<String, dynamic>? details}) =>
      post('/api/driver/incidents', {'kind': kind, 'vehicle_id': ?vehicleId, 'note': ?note, 'photos': photos, 'cant_drive': cantDrive, 'lat': ?lat, 'lng': ?lng, 'details': ?details});
  /// A photo on one of my rides (damage a rider caused, something left behind, the customer's car).
  Future<void> addRidePhoto(int rideId, String photo) => post('/api/driver/rides/$rideId/photos', {'photo': photo});
  Future<void> answerOffer(int id, bool take) => post('/api/offers/$id/${take ? 'accept' : 'decline'}', {});

  Future<void> take(Ride r, int myId) => patch('/api/rides/${r.id}', {'driver_id': myId});
  Future<void> giveBack(Ride r) => patch('/api/rides/${r.id}', {'driver_id': null});
  /// Booking: find an address (the shuttle asks the map service, with its own limits).
  Future<(List<FoundPlace>, String?)> findAddress(String text) async {
    final d = await get('/api/geocode?q=${Uri.encodeQueryComponent(text)}');
    final list = (d['results'] as List? ?? const [])
        .map((x) => x as Map<String, dynamic>)
        .map((x) => FoundPlace(x['label'].toString(), (x['lat'] as num).toDouble(), (x['lng'] as num).toDouble()))
        .toList();
    return (list, d['error'] as String?);
  }

  Future<List<Person>> advisors() async =>
      ((await get('/api/advisors'))['advisors'] as List).map((x) => Person((x as Map)['id'] as int, x['name'].toString())).toList();

  /// Book a ride (same checks as the website: service area, the drop-off wait, urgent needs a reason).
  Future<Booked> book(Map<String, dynamic> ride) async => Booked.fromJson(await post('/api/rides', ride));

  /// Desk: give a ride to a driver (or take it off them with null).
  Future<void> assign(Ride r, int? driverId) => patch('/api/rides/${r.id}', {'driver_id': driverId});
  Future<List<DriverInfo>> drivers() async =>
      ((await get('/api/drivers'))['drivers'] as List).map((d) => DriverInfo.fromJson(d as Map<String, dynamic>)).toList();

  /// Parts runs: stops out with me, a run today, and parts asking for a hand.
  Future<({int stops, int runs, int asks})> partsSummary() async {
    final j = await get('/api/parts/driver/summary');
    int n(Object? v) => v is num ? v.toInt() : 0;
    return (stops: n(j['stops']), runs: n(j['runs']), asks: n(j['asks']));
  }

  /// Team tab: who's on shift, what they're doing, and the base's line.
  Future<Team> team() async => Team.fromJson(await get('/api/driver/team'));
  /// Who else is on shift and how busy they are, plus rides waiting for a driver.
  Future<(List<Teammate>, int)> teamLine() async {
    final j = await get('/api/driver/team-line');
    return (((j['team'] as List?) ?? const []).whereType<Map>().map((m) => Teammate.fromJson(m.cast<String, dynamic>())).toList(), (j['waiting'] as num?)?.toInt() ?? 0);
  }
  Future<List<LoopRoute>> loops() async => ((await get('/api/loops'))['loops'] as List? ?? const []).whereType<Map>().where((m) => m['active'] == true).map((m) => LoopRoute.fromJson(m.cast<String, dynamic>())).toList();
  Future<void> setLoop(int? loopId) => post('/api/loops/assign', {'loop_id': loopId});

  /// The full website at this business, as this signed-in person (for the in-app manager site).
  String pageUrl(String path) => '${session!.base}$path';
  Future<void> setStatus(Ride r, String status) => patch('/api/rides/${r.id}', {'status': status});
  Future<void> arrived(Ride r, {bool undo = false}) => post('/api/rides/${r.id}/arrived', undo ? {'undo': true} : {});
  Future<void> cancel(Ride r, String reason) => patch('/api/rides/${r.id}', {'status': 'cancelled', 'cancel_reason': reason});
  Future<String> callThroughBusiness(Ride r) async => ((await post('/api/rides/${r.id}/call', {}))['message'] ?? 'Calling…').toString();
  Future<String> textThroughBusiness(Ride r, String body) async =>
      ((await post('/api/rides/${r.id}/text', {'body': body}))['message'] ?? 'Sent.').toString();

  Future<void> sendLocation({required double lat, required double lng, double? heading, double? speed, int? battery, bool charging = false}) =>
      post('/api/driver/location', {
        'lat': lat, 'lng': lng, 'heading': heading, 'speed': speed, 'battery': battery, 'charging': charging,
      });

  // ---------- the driver's own things (Me tab) ----------
  /// A picture the shuttle serves (the driver's photo), with the sign-in it needs.
  Uri fileUrl(String path) => _url(path);
  Map<String, String> get fileHeaders => {'Cookie': _headers['Cookie']!};
  Future<void> setPhoto(List<int> jpeg) async => post('/api/me/photo', {'image': 'data:image/jpeg;base64,${base64Encode(jpeg)}'});
  Future<void> removePhoto() async => delete('/api/me/photo');
  Future<MyHours> myHours([String? week]) async => MyHours.fromJson(await get('/api/driver/hours${week == null ? '' : '?week=$week'}'));

  // ---------- plumbing ----------

  Map<String, String> get _headers {
    final s = session;
    if (s == null) throw ApiError('Please sign in.', status: 401);
    return {'Cookie': 'sid=${s.sid}', 'Accept': 'application/json', 'Content-Type': 'application/json', 'X-Turas-App': 'driver'};
  }

  Uri _url(String path) => Uri.parse('${session!.base}$path');

  /// Live updates from the shuttle (server-sent events): yields the name of each change
  /// ('rides', 'drivers', 'moved', 'hello'…). Ends or errors when the connection drops.
  /// Van-moved messages are left out ([skip]): the app has no map of its own, and each message
  /// would wake the phone's radio every few seconds.
  Stream<String> events({String skip = 'moved'}) {
    StreamSubscription<String>? sub;
    var gone = false;
    late final StreamController<String> out;
    void fail(Object e, [StackTrace? st]) {
      if (gone) return; // nobody listening any more (signed out, app closed)
      gone = true;
      out.addError(e, st);
      out.close();
    }

    out = StreamController<String>(
      onListen: () async {
        try {
          final req = http.Request('GET', _url(skip.isEmpty ? '/api/events' : '/api/events?skip=$skip'));
          req.headers.addAll({..._headers, 'Accept': 'text/event-stream', 'Cache-Control': 'no-cache'});
          final res = await _http.send(req).timeout(_timeout);
          if (gone) {
            // Nobody wants it any more (the app went behind while it was opening): close it,
            // or it would stay open in the background.
            unawaited(res.stream.listen(null).cancel());
            return;
          }
          if (res.statusCode == 401) return fail(ApiError('Please sign in.', status: 401));
          if (res.statusCode != 200) return fail(ApiError('No live updates.', status: res.statusCode));
          var name = 'message';
          var hasData = false;
          // The shuttle sends a ping every 25 seconds; over a minute of silence means the line is dead.
          sub = res.stream.transform(utf8.decoder).transform(const LineSplitter()).timeout(const Duration(seconds: 70)).listen((line) {
            if (line.isEmpty) {
              if (hasData && !gone) out.add(name);
              name = 'message';
              hasData = false;
            } else if (line.startsWith('event:')) {
              name = line.substring(6).trim();
            } else if (line.startsWith('data:')) {
              hasData = true;
            }
          }, onError: fail, onDone: () {
            if (gone) return;
            gone = true;
            out.close();
          }, cancelOnError: true);
        } catch (e, st) {
          fail(e, st);
        }
      },
      onCancel: () {
        gone = true;
        return sub?.cancel();
      },
    );
    return out.stream;
  }

  /// Any call by method name (for taps saved while there was no signal).
  Future<Map<String, dynamic>> send(String method, String path, Map<String, dynamic> body) =>
      method == 'PATCH' ? patch(path, body) : method == 'GET' ? get(path) : post(path, body);

  /// End of shift: the shift, what got done, and anything still open.
  Future<ShiftSummary> shiftSummary() async => ShiftSummary.fromJson(await get('/api/driver/shift-summary'));

  Future<Map<String, dynamic>> get(String path) async => _check(await _send(() => _http.get(_url(path), headers: _headers)));
  Future<Map<String, dynamic>> post(String path, Map<String, dynamic> body) async =>
      _check(await _send(() => _http.post(_url(path), headers: _headers, body: jsonEncode(body))));
  Future<Map<String, dynamic>> delete(String path) async => _check(await _send(() => _http.delete(_url(path), headers: _headers)));
  Future<Map<String, dynamic>> patch(String path, Map<String, dynamic> body) async =>
      _check(await _send(() => _http.patch(_url(path), headers: _headers, body: jsonEncode(body))));

  Future<http.Response> _send(Future<http.Response> Function() go) async {
    try {
      return await go().timeout(_timeout);
    } on TimeoutException {
      throw ApiError('The shuttle server is taking too long. Check your signal and try again.');
    } on ApiError {
      rethrow;
    } catch (_) {
      throw ApiError("Can't reach the shuttle server. Check your internet connection.");
    }
  }

  Map<String, dynamic> _check(http.Response res) {
    final data = _json(res);
    if (res.statusCode >= 400) throw ApiError(_errorOf(data, res.statusCode), status: res.statusCode);
    return data;
  }

  static Map<String, dynamic> _json(http.Response res) {
    try {
      final d = jsonDecode(utf8.decode(res.bodyBytes));
      return d is Map<String, dynamic> ? d : {'data': d};
    } catch (_) {
      return {};
    }
  }

  static String _errorOf(Map<String, dynamic> d, int status) =>
      (d['error'] as String?) ??
      (status == 401 ? 'Please sign in again.' : status >= 500 ? 'The shuttle server had a problem. Try again.' : 'That didn’t work. Try again.');
}
