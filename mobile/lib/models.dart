// What the shuttle sends: the driver, the business's settings, rides, vans and ride offers.

import 'i18n.dart';
double? _d(Object? v) => v == null ? null : (v is num ? v.toDouble() : double.tryParse(v.toString()));
int? _i(Object? v) => v == null ? null : (v is num ? v.toInt() : int.tryParse(v.toString()));
String? _s(Object? v) => v?.toString();
DateTime? _t(Object? v) => v == null ? null : DateTime.tryParse(v.toString())?.toLocal();

class Me {
  Me({required this.id, required this.name, required this.roles, this.can = const [], this.role = '', this.home = '', required this.onDuty, this.vehicleId, required this.settings, this.onBreak, this.tips = const [], this.tipsAllowed = true, this.photoUrl, this.loopId});
  final int id;
  final String name;
  final List<String> roles;
  final List<String> can; // what this person may do (a manager can do everything)
  final String role; // strongest role: admin | advisor | driver
  final String home; // their main web page, e.g. /admin
  final bool onDuty;
  final int? vehicleId;
  final Settings settings;
  final OnBreak? onBreak; // on a break or lunch: no rides are offered
  final List<TipLink> tips; // the driver's own tip apps (tips go straight to them)
  final bool tipsAllowed; // false: a manager turned tips off for this driver
  final String? photoUrl; // the photo customers see, on the shuttle (/api/users/…/photo)
  final int? loopId; // the loop route they're driving, if any

  bool get isManager => role == 'admin';
  /// Drivers, and managers (who can drive too).
  bool get canDrive => can.contains('driver') || roles.contains('driver');
  /// Managers, service advisors and BDC: the Desk (all rides, assigning drivers).
  bool get canDesk => isManager || can.contains('advisor') || roles.contains('advisor') || roles.contains('bdc');
  bool get isStaff => canDrive || canDesk;
  String get firstName => name.split(' ').first;
  String get roleName => tr(isManager ? 'Manager' : (roles.contains('bdc') ? 'BDC' : canDesk ? 'Service advisor' : roles.contains('porter') ? 'Porter (backup driver)' : 'Driver'));

  factory Me.fromJson(Map<String, dynamic> j) {
    final u = j['user'] as Map<String, dynamic>;
    final roles = (u['roles'] as List?)?.map((e) => e.toString()).toList() ?? [u['role'].toString()];
    return Me(
      id: _i(u['id'])!,
      name: _s(u['name']) ?? '',
      roles: roles,
      can: (u['can'] as List?)?.map((e) => e.toString()).toList() ?? roles,
      role: _s(u['role']) ?? '',
      home: _s(u['home']) ?? '',
      onDuty: u['on_duty'] == true,
      vehicleId: _i(u['vehicle_id']),
      onBreak: u['on_break'] is Map ? OnBreak.fromJson((u['on_break'] as Map).cast<String, dynamic>()) : null,
      settings: Settings.fromJson((j['settings'] as Map?)?.cast<String, dynamic>() ?? const {}),
      tipsAllowed: u['tips_allowed'] != false,
      photoUrl: _s(u['photo_url']),
      loopId: _i(u['loop_id']),
      tips: (u['tips'] as List?)?.whereType<Map>().map((t) => TipLink.fromJson(t.cast<String, dynamic>())).toList() ?? const [],
    );
  }
}

/// One of the driver's tip apps. Zelle and Apple Cash have no web page (url is null):
/// customers see the email or phone to send to.
class TipLink {
  TipLink({required this.service, required this.serviceName, required this.handle, required this.show, this.url});
  final String service; // venmo | cashapp | paypal | zelle | applecash | buymeacoffee | kofi
  final String serviceName;
  final String handle;
  final String show; // how customers see it: @name, $name, an email…
  final String? url;
  factory TipLink.fromJson(Map<String, dynamic> j) => TipLink(
        service: _s(j['service']) ?? '',
        serviceName: _s(j['service_name']) ?? '',
        handle: _s(j['handle']) ?? '',
        show: _s(j['show']) ?? '',
        url: _s(j['url']),
      );
}

/// My hours: this driver's week from the timesheet (breaks taken out).
class MyHours {
  MyHours({required this.week, required this.prev, required this.next, required this.today, required this.days, required this.paidMin});
  final String week; // the Monday, yyyy-mm-dd
  final String prev;
  final String next;
  final String today;
  final List<DayHours> days;
  final int paidMin;
  factory MyHours.fromJson(Map<String, dynamic> j) => MyHours(
        week: _s(j['week']) ?? '',
        prev: _s(j['prev']) ?? '',
        next: _s(j['next']) ?? '',
        today: _s(j['today']) ?? '',
        days: (j['days'] as List? ?? const []).whereType<Map>().map((d) => DayHours.fromJson(d.cast<String, dynamic>())).toList(),
        paidMin: _i((j['totals'] as Map?)?['paid_min']) ?? 0,
      );
}

class DayHours {
  DayHours({required this.day, this.clockIn, this.clockOut, this.paidMin = 0, this.breakMin = 0, this.planned});
  final String day;
  final String? clockIn; // "08:00"
  final String? clockOut; // "16:30", or "still on"
  final int paidMin;
  final int breakMin;
  final String? planned; // "08:00–16:00"
  factory DayHours.fromJson(Map<String, dynamic> j) => DayHours(
        day: _s(j['day']) ?? '',
        clockIn: _s(j['in']),
        clockOut: _s(j['out']),
        paidMin: _i(j['paid_min']) ?? 0,
        breakMin: _i(j['break_min']) ?? 0,
        planned: _s(j['planned']),
      );
}

/// Hours and minutes: 8 h 30 min.
String hoursText(int min) => min < 60 ? '$min min' : '${min ~/ 60} h${min % 60 == 0 ? '' : ' ${min % 60} min'}';

/// The tip apps a driver can add, with a hint for the box.
const tipApps = <(String, String, String)>[
  ('venmo', 'Venmo', '@your-name'),
  ('cashapp', 'Cash App', r'$YourCashtag'),
  ('paypal', 'PayPal', 'YourPayPalMe'),
  ('zelle', 'Zelle', 'Email or phone for Zelle'),
  ('applecash', 'Apple Cash', 'Phone or email'),
  ('buymeacoffee', 'Buy Me a Coffee', 'your-page'),
  ('kofi', 'Ko-fi', 'your-page'),
];

/// A break or lunch the driver is on.
class OnBreak {
  OnBreak({required this.kind, this.at, this.back});
  final String kind; // break | lunch
  final DateTime? at;
  final DateTime? back; // when they said they'd be back
  bool get lunch => kind == 'lunch';
  factory OnBreak.fromJson(Map<String, dynamic> j) => OnBreak(kind: _s(j['kind']) ?? 'break', at: _t(j['at']), back: _t(j['back']));
}

/// The business: its name, where it is, and how calls and texts to customers go.
class Settings {
  Settings({required this.businessName, required this.place, this.lat, this.lng, this.address = '', this.arriveWaitMin = 5,
      this.callMode = 'personal', this.textMode = 'personal', this.canCall = true, this.canText = true, this.brandColor, this.dropoffWaitMin = 0, this.partsOn = false, this.features = const {}});
  final String businessName;
  final String place; // "dealership", "hotel", "office"…
  final double? lat;
  final double? lng;
  final String address;
  final int arriveWaitMin;
  /// How staff call customers: personal, hidden (*67), gvoice (Google Voice), zoom (Zoom Phone) or dealership (business number).
  final String callMode;
  /// How staff text customers: personal, gvoice, zoom or dealership.
  final String textMode;
  /// Call / Text buttons only show once a manager has set up calls and texts (Admin → Phone & email).
  /// Older servers don't say, so the buttons stay.
  final bool canCall;
  final bool canText;
  bool get callsThroughBusiness => callMode == 'dealership';
  bool get textsThroughBusiness => textMode == 'dealership';
  final String? brandColor;
  final int dropoffWaitMin; // drop offs leave at least this long after booking (0 = no wait)
  final bool partsOn; // this business has parts runs (drivers can get parts stops)
  /// What the business has switched on. A feature the server doesn't mention counts as on (older servers).
  final Map<String, bool> features;
  bool on(String key) => features[key] ?? true;

  factory Settings.fromJson(Map<String, dynamic> s) => Settings(
        businessName: _s(s['dealer_name']) ?? 'Your shuttle',
        place: (_s(s['place']) ?? '').trim().isEmpty ? 'dealership' : _s(s['place'])!.trim(),
        lat: _d(s['dealer_lat']),
        lng: _d(s['dealer_lng']),
        address: _s(s['dealer_address']) ?? '',
        arriveWaitMin: _i(s['arrive_wait_min']) ?? 5,
        partsOn: s['features'] is Map && (s['features'] as Map)['parts'] == true,
        callMode: _s(s['phone_calls']) ?? 'personal',
        textMode: _s(s['phone_texts']) ?? 'personal',
        canCall: s['can_call'] != false,
        canText: s['can_text'] != false,
        brandColor: _s(s['brand_color']),
        dropoffWaitMin: _i(s['dropoff_wait_min']) ?? 0,
        features: s['features'] is Map ? {for (final e in (s['features'] as Map).entries) '${e.key}': e.value == true} : const {},
      );
}

class Ride {
  Ride({required this.id, required this.customerName, this.lang = 'en', required this.type, required this.status, required this.address,
      this.lat, this.lng, this.scheduledAt, this.passengers = 1, this.urgent = false, this.urgentReason, this.notes, this.placeNotes = const [], this.reachBy, this.helpFrom, this.helpPlace,
      this.driverId, this.driverName, this.arrivedAt, this.customerReply, this.customerPhone, this.distanceMi, this.rank, this.trackUrl,
      this.accessible = false, this.flight, this.bags, this.riderStatus, this.riderDoor,
      this.reachText = 'none', this.reachTextEvent, this.reachTextAt, this.linkSeenAt});
  final int id;
  final String customerName;
  final String lang; // the customer's language for texts: en | es
  final String type; // pickup | dropoff
  final String status; // requested | assigned | en_route | onboard | completed | cancelled
  final String address;
  final double? lat;
  final double? lng;
  final DateTime? scheduledAt;
  final int passengers;
  final bool urgent;
  final String? urgentReason;
  final String? notes;
  final List<String> placeNotes; // notes drivers had at this address before
  final String? reachBy; // 'text' | 'call' | null: how the customer would like to be reached
  final String? helpFrom; // taken for another location in the group: its name
  final String? helpPlace; // ...and its address (start of a drop off, end of a pick up)
  final int? driverId;
  final String? driverName;
  final DateTime? arrivedAt;
  final String? customerReply; // coming | five_minutes
  final String? customerPhone;
  final double? distanceMi;
  final int? rank;
  final String? trackUrl; // the customer's tracking link
  final bool accessible; // needs a wheelchair-accessible van
  final String? flight; // airline flight number, e.g. UA1234
  final int? bags;
  final String? riderStatus; // what the rider said on the tracking page: landed | bags | curb
  final String? riderDoor; // the door or curb they're at
  // Does the customer know you're coming? The last automatic text and when they last had their link open.
  final String reachText; // sent | failed | none
  final String? reachTextEvent; // booked | en_route | arrived | reminder | ready_booked | car_ready
  final DateTime? reachTextAt;
  final DateTime? linkSeenAt;

  bool get isPickup => type == 'pickup';
  String get firstName => customerName.split(' ').first;

  factory Ride.fromJson(Map<String, dynamic> j) => Ride(
        id: _i(j['id'])!,
        customerName: _s(j['customer_name']) ?? 'Customer',
        lang: _s(j['lang']) == 'es' ? 'es' : 'en',
        type: _s(j['type']) ?? 'pickup',
        status: _s(j['status']) ?? 'requested',
        address: _s(j['address']) ?? '',
        lat: _d(j['lat']),
        lng: _d(j['lng']),
        scheduledAt: _t(j['scheduled_at']),
        passengers: _i(j['passengers']) ?? 1,
        urgent: j['priority'] == 'urgent',
        urgentReason: _s(j['urgent_reason']),
        notes: _s(j['notes']),
        placeNotes: (j['place_notes'] as List? ?? const []).map((e) => '$e').toList(),
        reachBy: ['text', 'call'].contains(j['reach_by']) ? j['reach_by'] as String : null,
        helpFrom: j['help_from'] as String?, helpPlace: j['help_place'] as String?,
        driverId: _i(j['driver_id']),
        driverName: _s(j['driver_name']),
        arrivedAt: _t(j['arrived_at']),
        customerReply: _s(j['customer_reply']),
        customerPhone: _s(j['customer_phone']),
        distanceMi: _d(j['distance_mi']),
        rank: _i(j['rank']),
        trackUrl: _s(j['track_url']),
        accessible: j['accessible'] == true || j['accessible'] == 1,
        flight: _s(j['flight']),
        bags: _i(j['bags']),
        riderStatus: _s(j['rider_status']),
        riderDoor: _s(j['rider_door']),
        reachText: ['sent', 'failed'].contains((j['reach'] as Map?)?['text']) ? (j['reach'] as Map)['text'] as String : 'none',
        reachTextEvent: _s((j['reach'] as Map?)?['text_event']),
        reachTextAt: _t((j['reach'] as Map?)?['text_at']),
        linkSeenAt: _t((j['reach'] as Map?)?['link_seen_at']),
      );
}

/// Open rides in the order the shuttle suggests (closest and most urgent first).
class RideList {
  RideList(this.rides);
  final List<Ride> rides;
  factory RideList.fromJson(Map<String, dynamic> j) {
    final all = {for (final r in (j['rides'] as List? ?? const [])) _i((r as Map)['id'])!: Ride.fromJson(r.cast<String, dynamic>())};
    final order = (j['queue'] as List? ?? const []).map((e) => _i(e)!).toList();
    final sorted = [for (final id in order) if (all[id] != null) all[id]!];
    for (final r in all.values) {
      if (!order.contains(r.id)) sorted.add(r);
    }
    return RideList(sorted);
  }
  List<Ride> mine(int me) => rides.where((r) => r.driverId == me).toList();
  List<Ride> waiting() => rides.where((r) => r.driverId == null).toList();
}

class Vehicle {
  Vehicle({required this.id, required this.name, required this.status, this.use, this.seats, this.driverName, this.driverId});
  final int id;
  final String name;
  final String status;
  final String? use;
  final int? seats;
  final String? driverName;
  final int? driverId;
  bool get usable => status == 'available' && use != 'loaner';
  factory Vehicle.fromJson(Map<String, dynamic> j) => Vehicle(
        id: _i(j['id'])!,
        name: _s(j['name']) ?? 'Van',
        status: _s(j['status']) ?? 'available',
        use: _s(j['use']),
        seats: _i(j['seats']),
        driverName: _s(j['driver_name']),
        driverId: _i(j['driver_id']),
      );
}

/// The pre-shift checklist the manager set (Vehicles → Pre-shift checklist).
class Checklist {
  Checklist({required this.on, required this.items, required this.doneToday});
  final bool on;
  final List<String> items;
  final bool doneToday;
  factory Checklist.fromJson(Map<String, dynamic> j) => Checklist(
        on: j['on'] == true,
        items: (j['items'] as List? ?? const []).map((x) => x.toString()).toList(),
        doneToday: j['done_today'] == true,
      );
}

/// A shift on the manager's schedule.
class PlannedShift {
  PlannedShift({required this.day, required this.start, required this.end, this.vehicleId, this.vehicleName, this.note});
  final String day; // YYYY-MM-DD (the business's day)
  final String start; // HH:MM
  final String end;
  final int? vehicleId;
  final String? vehicleName;
  final String? note;
  factory PlannedShift.fromJson(Map<String, dynamic> j) => PlannedShift(
        day: _s(j['day']) ?? '',
        start: _s(j['start']) ?? '',
        end: _s(j['end']) ?? '',
        vehicleId: _i(j['vehicle_id']),
        vehicleName: _s(j['vehicle_name']),
        note: (_s(j['note']) ?? '').isEmpty ? null : _s(j['note']),
      );
  /// "8:30am–5pm"
  String get hours => '${_hm(start)}–${_hm(end)}';
  static String _hm(String t) {
    final p = t.split(':');
    if (p.length != 2) return t;
    final h = int.tryParse(p[0]) ?? 0;
    final m = int.tryParse(p[1]) ?? 0;
    return '${h % 12 == 0 ? 12 : h % 12}${m == 0 ? '' : ':${m.toString().padLeft(2, '0')}'}${h < 12 ? 'am' : 'pm'}';
  }
}

class MySchedule {
  MySchedule({required this.today, required this.shifts});
  final String today;
  final List<PlannedShift> shifts;
  PlannedShift? get todays => shifts.where((s) => s.day == today).firstOrNull;
  factory MySchedule.fromJson(Map<String, dynamic> j) => MySchedule(
        today: _s(j['today']) ?? '',
        shifts: (j['shifts'] as List? ?? const []).map((x) => PlannedShift.fromJson(x as Map<String, dynamic>)).toList(),
      );
}

class Offer {
  Offer({required this.id, required this.rideId, required this.customerName, required this.type, required this.address,
      this.scheduledAt, this.passengers = 1, this.urgent = false, required this.secondsLeft, required this.receivedAt,
      this.miles, this.minutes, this.extraMinutes, this.moving = false, this.busy = false, this.rotation = false});
  final int id;
  final int rideId;
  final String customerName;
  final String type;
  final String address;
  final DateTime? scheduledAt;
  final int passengers;
  final bool urgent;
  final int secondsLeft;
  final DateTime receivedAt;
  /// How far the customer is (null: their address isn't on the map), and how long to get there.
  final double? miles;
  final int? minutes;
  /// How much longer the trip back to the dealership takes with this ride.
  final int? extraMinutes;
  /// The van was moving when it was offered: longer to answer, and answer once stopped.
  final bool moving;
  /// Offered while finishing another ride, or on the way back with customers on board.
  final bool busy;
  final bool rotation;
  int get secondsNow => (secondsLeft - DateTime.now().difference(receivedAt).inSeconds).clamp(0, 9999);
  factory Offer.fromJson(Map<String, dynamic> j) => Offer(
        id: _i(j['id'])!,
        rideId: _i(j['ride_id']) ?? 0,
        customerName: _s(j['customer_name']) ?? 'Customer',
        type: _s(j['type']) ?? 'pickup',
        address: _s(j['address']) ?? '',
        scheduledAt: _t(j['scheduled_at']),
        passengers: _i(j['passengers']) ?? 1,
        urgent: j['priority'] == 'urgent',
        secondsLeft: _i(j['seconds_left']) ?? 0,
        receivedAt: DateTime.now(),
        miles: _d(j['miles']),
        minutes: _i(j['minutes']),
        extraMinutes: _i(j['extra_minutes']),
        moving: j['moving'] == 1 || j['moving'] == true,
        busy: j['busy'] == 1 || j['busy'] == true,
        rotation: j['rotation'] == 1 || j['rotation'] == true,
      );
}

/// A driver, for the Desk (on shift or not).
class DriverInfo {
  DriverInfo({required this.id, required this.name, required this.onDuty, this.vehicleName, this.openRides = 0, this.lastSeen, this.phone});
  final int id;
  final String name;
  final bool onDuty;
  final String? vehicleName;
  final int openRides;
  final DateTime? lastSeen;
  final String? phone;
  factory DriverInfo.fromJson(Map<String, dynamic> j) => DriverInfo(
        id: _i(j['id'])!,
        name: _s(j['name']) ?? 'Driver',
        onDuty: j['on_duty'] == true,
        vehicleName: _s(j['vehicle_name']),
        openRides: _i(j['open_rides']) ?? 0,
        lastSeen: _t(j['last_loc_at']),
        phone: _s(j['phone']),
      );
}

/// Someone on shift, for the Team tab: their van, what they're doing, and a number to call.
class TeamMate {
  TeamMate({required this.id, required this.name, this.vehicleName, this.phone, this.at, this.doing = 'free', this.me = false});
  final int id;
  final String name;
  final String? vehicleName;
  final String? phone;
  final DateTime? at; // when their phone last sent its location
  final String doing; // free | to_pickup | to_dropoff | with_customer | has_rides
  final bool me;
  factory TeamMate.fromJson(Map<String, dynamic> j) => TeamMate(
        id: _i(j['id'])!,
        name: _s(j['name']) ?? 'Driver',
        vehicleName: _s(j['vehicle_name']),
        phone: _s(j['phone']),
        at: _t(j['at']),
        doing: _s(j['doing']) ?? 'free',
        me: j['me'] == true,
      );
}

/// Everyone on shift, and the business's own line.
class Team {
  Team({required this.drivers, this.baseName = '', this.baseWord = 'dealership', this.basePhone});
  final List<TeamMate> drivers;
  final String baseName;
  final String baseWord;
  final String? basePhone;
  factory Team.fromJson(Map<String, dynamic> j) {
    final base = (j['base'] as Map<String, dynamic>?) ?? const {};
    return Team(
      drivers: ((j['drivers'] as List?) ?? const []).map((d) => TeamMate.fromJson(d as Map<String, dynamic>)).toList(),
      baseName: _s(base['name']) ?? '',
      baseWord: _s(base['word']) ?? 'dealership',
      basePhone: _s(base['phone']),
    );
  }
}

/// An address search result.
class FoundPlace {
  const FoundPlace(this.label, this.lat, this.lng);
  final String label;
  final double lat;
  final double lng;
}

class Person {
  const Person(this.id, this.name);
  final int id;
  final String name;
}

/// What the shuttle said after booking.
class Booked {
  Booked({required this.ride, this.adjustedTo, this.waitMin = 0});
  final Ride ride;
  final DateTime? adjustedTo; // a drop off moved later to respect the wait time
  final int waitMin;
  factory Booked.fromJson(Map<String, dynamic> j) => Booked(
        ride: Ride.fromJson(j['ride'] as Map<String, dynamic>),
        adjustedTo: _t(j['adjusted_to']),
        waitMin: _i(j['wait_min']) ?? 0,
      );
}

/// End of shift: how long, how far, what got done, and anything still open.
class ShiftSummary {
  ShiftSummary({this.startedAt, this.endedAt, this.vehicle, this.miles = 0, this.movingMin = 0, this.minutes = 0, this.rides = 0, this.pickups = 0,
      this.dropoffs = 0, this.people = 0, this.noShows = 0, this.thanks = 0, this.open = const [], this.partsStops, this.partsTickets = 0, this.coresBack = 0, this.partsOut = 0});
  final DateTime? startedAt;
  final DateTime? endedAt;
  final String? vehicle;
  final double miles;
  final int movingMin;
  final int minutes;
  final int rides;
  final int pickups;
  final int dropoffs;
  final int people;
  final int noShows;
  final int thanks; // kind words from customers during the shift
  final List<Ride> open; // rides still with this driver
  final int? partsStops; // null: no parts runs at this business
  final int partsTickets;
  final int coresBack;
  final int partsOut; // parts stops still out with this driver
  factory ShiftSummary.fromJson(Map<String, dynamic> j) {
    final s = (j['shift'] as Map?)?.cast<String, dynamic>();
    final r = (j['rides'] as Map?)?.cast<String, dynamic>() ?? const {};
    final p = (j['parts'] as Map?)?.cast<String, dynamic>();
    return ShiftSummary(
      startedAt: _t(s?['started_at']),
      endedAt: _t(s?['ended_at']),
      vehicle: _s(s?['vehicle']),
      miles: _d(s?['miles']) ?? 0,
      movingMin: _i(s?['moving_min']) ?? 0,
      minutes: _i(s?['minutes']) ?? 0,
      rides: _i(r['done']) ?? 0,
      pickups: _i(r['pickups']) ?? 0,
      dropoffs: _i(r['dropoffs']) ?? 0,
      people: _i(r['people']) ?? 0,
      noShows: _i(r['no_shows']) ?? 0,
      thanks: _i(j['thanks']) ?? 0,
      open: ((j['open'] as List?) ?? const []).map((x) => Ride.fromJson({'address': '', ...(x as Map).cast<String, dynamic>()})).toList(),
      partsStops: p == null ? null : _i(p['stops']) ?? 0,
      partsTickets: _i(p?['tickets']) ?? 0,
      coresBack: _i(p?['cores_back']) ?? 0,
      partsOut: _i(p?['out']) ?? 0,
    );
  }
}

// ---------- parts runs ----------

class PartsShop {
  PartsShop({required this.id, required this.name, this.address = '', this.lat, this.lng, this.phone, this.contact, this.hours, this.notes});
  final int id;
  final String name;
  final String address;
  final double? lat;
  final double? lng;
  final String? phone;
  final String? contact;
  final String? hours; // receiving hours
  final String? notes; // "back door, ring bell"
  factory PartsShop.fromJson(Map<String, dynamic> j) => PartsShop(
        id: _i(j['id'])!, name: _s(j['name']) ?? 'Shop', address: _s(j['address']) ?? '', lat: _d(j['lat']), lng: _d(j['lng']),
        phone: _s(j['phone']), contact: _s(j['contact']), hours: _s(j['hours']), notes: _s(j['notes']));
}

class PartsTicket {
  PartsTicket({required this.id, this.invoice, this.boxes = 1, this.note, this.cores = 0});
  final int id;
  final String? invoice;
  final int boxes;
  final String? note;
  final int cores;
  String get title => (invoice ?? '').isNotEmpty ? 'Invoice $invoice' : 'Ticket $id';
  factory PartsTicket.fromJson(Map<String, dynamic> j) =>
      PartsTicket(id: _i(j['id'])!, invoice: _s(j['invoice']), boxes: _i(j['boxes']) ?? 1, note: _s(j['note']), cores: _i(j['cores']) ?? 0);
}

/// One stop: a shop, the tickets for it, cores to bring back, and about when the driver gets there.
class PartsStop {
  PartsStop({required this.shop, required this.tickets, this.cores = 0, this.hot = false, this.help = false, this.signature = 'off', this.eta});
  final PartsShop shop;
  final List<PartsTicket> tickets;
  final int cores;
  final bool hot;
  final bool help; // carried as a shuttle driver helping out
  final String signature; // off | ask | require
  final DateTime? eta;
  int get boxes => tickets.fold(0, (n, t) => n + t.boxes);
  factory PartsStop.fromJson(Map<String, dynamic> j) => PartsStop(
        shop: PartsShop.fromJson((j['shop'] as Map).cast<String, dynamic>()),
        tickets: ((j['tickets'] as List?) ?? const []).map((t) => PartsTicket.fromJson((t as Map).cast<String, dynamic>())).toList(),
        cores: _i(j['cores']) ?? 0,
        hot: j['hot'] == true,
        help: j['help'] == true,
        signature: _s(j['signature']) ?? 'off',
        eta: _t(j['eta']),
      );
}

class PartsRun {
  PartsRun({required this.id, required this.name, required this.leaveAt, this.startedAt, this.finishedAt, this.loaded = 0});
  final int id;
  final String name;
  final String leaveAt; // "23:30"
  final DateTime? startedAt;
  final DateTime? finishedAt;
  final int loaded; // tickets loaded, waiting for it to leave
  factory PartsRun.fromJson(Map<String, dynamic> j) => PartsRun(
        id: _i(j['id'])!, name: _s(j['name']) ?? 'Run', leaveAt: _s(j['leave_at']) ?? '', startedAt: _t(j['started_at']), finishedAt: _t(j['finished_at']), loaded: _i(j['loaded']) ?? 0);
}

/// "Parts needs a hand": a small part to drop on the way.
class PartsAsk {
  PartsAsk({required this.id, required this.shopName, this.address = '', this.boxes = 1, this.invoice, this.note, this.miles, this.endsAt});
  final int id;
  final String shopName;
  final String address;
  final int boxes;
  final String? invoice;
  final String? note;
  final double? miles;
  final DateTime? endsAt;
  factory PartsAsk.fromJson(Map<String, dynamic> j) => PartsAsk(
        id: _i(j['id'])!, shopName: _s(j['shop_name']) ?? 'Shop', address: _s(j['address']) ?? '', boxes: _i(j['boxes']) ?? 1,
        invoice: _s(j['invoice']), note: _s(j['note']), miles: _d(j['miles']), endsAt: _t(j['ends_at']));
}

/// The driver's parts day.
class PartsDay {
  PartsDay({this.runs = const [], this.stops = const [], this.asks = const [], this.photo = true, this.signature = 'off', this.failReasons = const []});
  final List<PartsRun> runs;
  final List<PartsStop> stops;
  final List<PartsAsk> asks;
  final bool photo; // a photo is needed at each stop
  final String signature;
  final List<String> failReasons;
  factory PartsDay.fromJson(Map<String, dynamic> j) => PartsDay(
        runs: ((j['runs'] as List?) ?? const []).map((x) => PartsRun.fromJson((x as Map).cast<String, dynamic>())).toList(),
        stops: ((j['stops'] as List?) ?? const []).map((x) => PartsStop.fromJson((x as Map).cast<String, dynamic>())).toList(),
        asks: ((j['asks'] as List?) ?? const []).map((x) => PartsAsk.fromJson((x as Map).cast<String, dynamic>())).toList(),
        photo: j['photo'] != false,
        signature: _s(j['signature']) ?? 'off',
        failReasons: ((j['fail_reasons'] as List?) ?? const ['Closed', 'Nobody there to take it', 'Wrong address', 'They refused it', 'Ran out of time']).map((e) => e.toString()).toList(),
      );
}

// ---------- Crew: time off, shift swaps, backup calls, problem reports ----------

String _shortDay(String day) {
  final d = DateTime.tryParse(day);
  if (d == null) return day;
  const wd = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const mo = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return bi('${wd[d.weekday - 1]}, ${mo[d.month - 1]} ${d.day}', '${tr(wd[d.weekday - 1])} ${d.day} ${tr(mo[d.month - 1])}');
}

/// Time off a driver asked for.
class TimeOff {
  TimeOff({required this.id, required this.from, required this.to, required this.status, this.note = '', this.answer = ''});
  final int id;
  final String from; // YYYY-MM-DD
  final String to;
  final String status; // pending | approved | declined
  final String note;
  final String answer; // the manager's reason
  factory TimeOff.fromJson(Map<String, dynamic> j) => TimeOff(
      id: _i(j['id'])!, from: _s(j['from']) ?? '', to: _s(j['to']) ?? '', status: _s(j['status']) ?? 'pending', note: _s(j['note']) ?? '', answer: _s(j['answer']) ?? '');
  String get days => from == to ? _shortDay(from) : '${_shortDay(from)} – ${_shortDay(to)}';
  String get statusText => tr(const {'pending': 'Waiting for a manager', 'approved': 'Approved', 'declined': 'Declined'}[status] ?? status);
}

/// A shift a driver offered to someone else.
class ShiftSwap {
  ShiftSwap({required this.id, required this.day, required this.status, required this.fromName, this.toId, this.takerName, this.hours, this.note = ''});
  final int id;
  final String day;
  final String status; // open | taken | approved | declined
  final String fromName;
  final int? toId; // offered to one person (null: anyone)
  final String? takerName;
  final String? hours; // "8am–4pm"
  final String note;
  factory ShiftSwap.fromJson(Map<String, dynamic> j) => ShiftSwap(
      id: _i(j['id'])!, day: _s(j['day']) ?? '', status: _s(j['status']) ?? 'open', fromName: _s(j['from_name']) ?? '',
      toId: _i(j['to_id']), takerName: _s(j['taker_name']), hours: _s(j['hours']), note: _s(j['note']) ?? '');
  String get dayName => _shortDay(day);
  String get statusText => tr(const {'open': 'Offered, nobody yet', 'taken': 'Taken, waiting for a manager', 'approved': 'Covered', 'declined': 'Declined, still yours'}[status] ?? status);
}

class CrewMate {
  CrewMate(this.id, this.name);
  final int id;
  final String name;
}

/// Everything on "My shifts" besides the shifts: time off, offered shifts, shifts up for grabs.
class CrewRequests {
  CrewRequests({this.timeOff = const [], this.mySwaps = const [], this.openSwaps = const [], this.people = const [], this.swapsNeedOk = true, this.timeOffOn = true, this.swapsOn = true});
  final List<TimeOff> timeOff;
  final List<ShiftSwap> mySwaps;
  final List<ShiftSwap> openSwaps;
  final List<CrewMate> people;
  final bool swapsNeedOk;
  final bool timeOffOn; // the business can switch time off requests off
  final bool swapsOn; // ...and shift swaps
  factory CrewRequests.fromJson(Map<String, dynamic> j) {
    List<Map<String, dynamic>> l(String k) => (j[k] as List? ?? const []).cast<Map<String, dynamic>>();
    return CrewRequests(
      timeOff: l('time_off').map(TimeOff.fromJson).toList(),
      mySwaps: l('my_swaps').map(ShiftSwap.fromJson).toList(),
      openSwaps: l('open_swaps').map(ShiftSwap.fromJson).toList(),
      people: l('people').map((p) => CrewMate(_i(p['id'])!, _s(p['name']) ?? '')).toList(),
      swapsNeedOk: j['swaps_need_ok'] != false,
      timeOffOn: j['time_off_on'] != false,
      swapsOn: j['swaps_on'] != false,
    );
  }
  /// My offer for that day that's still out (open or taken).
  ShiftSwap? offered(String day) {
    for (final s in mySwaps) {
      if (s.day == day && (s.status == 'open' || s.status == 'taken')) return s;
    }
    return null;
  }
}

/// "Can you drive the shuttle?" from the front desk or a manager.
class BackupCall {
  BackupCall({required this.id, this.by, this.note = '', this.answer});
  final int id;
  final String? by;
  final String note;
  final String? answer; // null | yes | no
  factory BackupCall.fromJson(Map<String, dynamic> j) => BackupCall(id: _i(j['id'])!, by: _s(j['by']), note: _s(j['note']) ?? '', answer: _s(j['answer']));
}

/// A problem the driver reported (damage, accident, breakdown).
class Incident {
  Incident({required this.id, required this.kindName, this.vehicleName, required this.at, required this.status, this.fixedNote = ''});
  final int id;
  final String kindName;
  final String? vehicleName;
  final DateTime at;
  final String status; // open | fixed
  final String fixedNote;
  factory Incident.fromJson(Map<String, dynamic> j) => Incident(
      id: _i(j['id'])!, kindName: _s(j['kind_name']) ?? 'Problem', vehicleName: _s(j['vehicle_name']),
      at: DateTime.tryParse(_s(j['at']) ?? '')?.toLocal() ?? DateTime.now(), status: _s(j['status']) ?? 'open', fixedNote: _s(j['fixed_note']) ?? '');
}

/// Another driver on shift, for the line on Today: how busy they are.
/// One of a teammate's customers on the "Who has who" box.
class TeammateRide {
  TeammateRide({required this.customer, required this.type, required this.status, this.at, this.arrived = false});
  final String customer; // first name and last initial
  final String type; // pickup | dropoff
  final String status;
  final DateTime? at;
  final bool arrived;
  factory TeammateRide.fromJson(Map<String, dynamic> j) => TeammateRide(
      customer: _s(j['customer']) ?? '', type: _s(j['type']) ?? 'pickup', status: _s(j['status']) ?? 'assigned', at: _t(j['at']), arrived: j['arrived'] == true);
}

class Teammate {
  Teammate({required this.name, required this.rides, required this.onBreak, this.freeAt, this.who = const []});
  final String name;
  final int rides;
  final bool onBreak;
  final DateTime? freeAt;
  final List<TeammateRide> who; // whose rides they have (newer shuttles only)
  factory Teammate.fromJson(Map<String, dynamic> j) => Teammate(
        name: _s(j['name']) ?? '',
        rides: _i(j['rides']) ?? 0,
        onBreak: j['on_break'] == true,
        freeAt: _s(j['free_at']) == null ? null : DateTime.tryParse(_s(j['free_at'])!)?.toLocal(),
        who: ((j['who'] as List?) ?? const []).whereType<Map>().map((m) => TeammateRide.fromJson(m.cast<String, dynamic>())).toList(),
      );
}

/// A loop route a driver can drive (riders at the stops see the van on a public map).
class LoopRoute {
  LoopRoute({required this.id, required this.name, required this.stops});
  final int id;
  final String name;
  final int stops;
  factory LoopRoute.fromJson(Map<String, dynamic> j) => LoopRoute(id: _i(j['id'])!, name: _s(j['name']) ?? '', stops: (j['stops'] as List?)?.length ?? 0);
}
