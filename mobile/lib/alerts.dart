// Phone notifications: a new ride for you (or waiting for a driver while you're on shift), ride
// offers, and reaching a stop. They show even when the app is in the background during a shift.
//
// Every alert starts with the same short "heads up" sound, then its own sound, so a driver knows
// what it is without looking (the app then says it out loud too: see Driver.sayAlert):
//   ride offer          heads up + ding ding ding … (read out loud) … ding ding ding ding, twice
//   ride given to you   heads up + ding-dong
//   new ride waiting    heads up + one beep
//   at a stop           heads up + tick-tick
// Each also buzzes in its own pattern. The sounds are in android/app/src/main/res/raw; iPhones
// use their own notification sound (and the same voice).
import 'dart:typed_data';

import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

import 'driver.dart';
import 'models.dart';
import 'steps.dart';
import 'i18n.dart';

Int64List _buzz(List<int> ms) => Int64List.fromList([0, ...ms]);

class PhoneAlerts implements Alerts {
  final FlutterLocalNotificationsPlugin _n = FlutterLocalNotificationsPlugin();
  bool _ready = false;

  // Android fixes a channel's sound and buzz when it's first made, so these have new names.
  static final _assigned = AndroidNotificationDetails('alert_assigned', 'Ride given to you',
      channelDescription: 'A ride the desk gave you: heads up, then ding-dong',
      importance: Importance.high, priority: Priority.high, category: AndroidNotificationCategory.message,
      sound: const RawResourceAndroidNotificationSound('alert_assigned'), enableVibration: true, vibrationPattern: _buzz([300, 120, 300]));
  static final _waiting = AndroidNotificationDetails('alert_waiting', 'New ride waiting',
      channelDescription: 'A new ride waiting for a driver while you are on shift: heads up, then one beep',
      importance: Importance.high, priority: Priority.high, category: AndroidNotificationCategory.message,
      sound: const RawResourceAndroidNotificationSound('alert_waiting'), enableVibration: true, vibrationPattern: _buzz([150]));
  static final _offer = AndroidNotificationDetails('alert_offer', 'Ride near you',
      channelDescription: 'A ride offered to you: heads up, then ding ding ding, read out loud',
      importance: Importance.max, priority: Priority.max, category: AndroidNotificationCategory.call,
      sound: const RawResourceAndroidNotificationSound('alert_offer'), enableVibration: true, vibrationPattern: _buzz([200, 100, 200, 100, 200]));
  static final _offerMore = AndroidNotificationDetails('alert_offer_more', 'Ride near you (after it is read out)',
      channelDescription: 'Ding ding ding ding, after a ride offer is read out loud',
      importance: Importance.max, priority: Priority.max, category: AndroidNotificationCategory.call,
      sound: const RawResourceAndroidNotificationSound('alert_offer_more'), enableVibration: true, vibrationPattern: _buzz([200, 100, 200, 100, 200, 100, 200]));
  static final _stop = AndroidNotificationDetails('alert_stop', "You're at a stop",
      channelDescription: "You reached a customer's stop: heads up, then tick-tick",
      importance: Importance.high, priority: Priority.high, category: AndroidNotificationCategory.message,
      sound: const RawResourceAndroidNotificationSound('alert_stop'), enableVibration: true, vibrationPattern: _buzz([60, 60, 60]));
  static const _ios = DarwinNotificationDetails(presentAlert: true, presentBanner: true, presentList: true, presentSound: true);

  Future<void> _init() async {
    if (_ready || kIsWeb) return;
    await _n.initialize(
      settings: const InitializationSettings(
        android: AndroidInitializationSettings('@mipmap/ic_launcher'),
        iOS: DarwinInitializationSettings(requestAlertPermission: false, requestBadgePermission: false, requestSoundPermission: false),
      ),
    );
    _ready = true;
  }

  @override
  Future<void> ask() async {
    try {
      await _init();
      await _n.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>()?.requestNotificationsPermission();
      await _n.resolvePlatformSpecificImplementation<IOSFlutterLocalNotificationsPlugin>()?.requestPermissions(alert: true, sound: true, badge: false);
    } catch (_) {/* the app still works without notifications */}
  }

  @override
  void newRides(List<Ride> rides, int me) {
    if (rides.isEmpty) return;
    final r = rides.first;
    final mine = r.driverId == me;
    final more = rides.length > 1 ? bi(' (+${rides.length - 1} more)', ' (+${rides.length - 1} más)') : '';
    _show(r.id, mine ? tr('Ride assigned to you') : tr('New ride waiting'),
        '${r.customerName} · ${typeLabel[r.type]} ${clock(r.scheduledAt)}$more', NotificationDetails(android: mine ? _assigned : _waiting, iOS: _ios));
  }

  String _offerBody(Offer o) => o.miles == null
      ? bi('${typeLabel[o.type]} · ${o.address}: not on the map, check it before you go.', '${typeLabel[o.type]} · ${o.address}: no está en el mapa, confírmala antes de ir.')
      : bi('${typeLabel[o.type]} · ${o.miles} mi away${o.extraMinutes != null ? ' · adds about ${o.extraMinutes} min' : ''}. Open the app to take it.',
          '${typeLabel[o.type]} · a ${o.miles} mi${o.extraMinutes != null ? ' · agrega unos ${o.extraMinutes} min' : ''}. Abre la app para tomarlo.');

  @override
  void offer(Offer o) {
    _show(100000 + o.id, bi('🚐 Ride near you: ${o.customerName}', '🚐 Viaje cerca: ${o.customerName}'), _offerBody(o), NotificationDetails(android: _offer, iOS: _ios));
  }

  @override
  void offerMore(Offer o) {
    _show(100000 + o.id, bi('🚐 Ride near you: ${o.customerName}', '🚐 Viaje cerca: ${o.customerName}'), _offerBody(o), NotificationDetails(android: _offerMore, iOS: _ios));
  }

  @override
  void offerDone(Offer o) {
    try {
      _n.cancel(id: 100000 + o.id);
    } catch (_) {/* already gone */}
  }

  @override
  void atStop(Ride r) {
    _show(200000 + r.id, bi("📍 You're at ${r.customerName}'s stop", '📍 Llegaste a la parada de ${r.customerName}'), tr("Open the app and tap I'm here, so they know to come out."),
        NotificationDetails(android: _stop, iOS: _ios));
  }

  @override
  void sample(String kind) {
    final d = switch (kind) { 'offer' => _offer, 'assigned' => _assigned, 'waiting' => _waiting, _ => _stop };
    _show(300000, bi('🔔 Sample alert', '🔔 Aviso de muestra'), bi('This is how it sounds.', 'Así suena.'), NotificationDetails(android: d, iOS: _ios));
  }

  Future<void> _show(int id, String title, String body, NotificationDetails d) async {
    try {
      await _init();
      await _n.show(id: id, title: title, body: body, notificationDetails: d);
    } catch (_) {/* never let a notification break the app */}
  }
}
