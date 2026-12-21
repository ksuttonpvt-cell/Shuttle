// Turas Lúbtha Driver: the shuttle driver's app for Android and iPhone.
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'i18n.dart';

import 'alerts.dart';
import 'awake.dart';
import 'api.dart';
import 'demo.dart';
import 'driver.dart';
import 'tracker.dart';
import 'voice.dart';
import 'ui/book.dart';
import 'ui/crew.dart';
import 'ui/home.dart';
import 'ui/parts.dart';
import 'ui/shift.dart';
import 'ui/sign_in.dart';
import 'ui/theme.dart';

/// A made-up shuttle for screenshots: flutter build web --dart-define=DEMO=true
/// (?screen=signin, shift, offer, rides, desk or me; &role=admin or advisor). Never part of the real app.
const demo = bool.fromEnvironment('DEMO');
final navigatorKey = GlobalKey<NavigatorState>();

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  Lang.es = WidgetsBinding.instance.platformDispatcher.locale.languageCode == 'es'; // starts in the phone's language
  if (demo) return _demo();
  // Android phones update from the shuttle PC; iPhones update through Apple.
  final driver = Driver(tracker: Tracker(), alerts: PhoneAlerts(), voice: PhoneVoice(), canUpdate: !kIsWeb && defaultTargetPlatform == TargetPlatform.android);
  runApp(TurasDriverApp(driver: driver));
  driver.start();
}

void _demo() {
  final screen = Uri.base.queryParameters['screen'] ?? 'today';
  if (Uri.base.queryParameters['lang'] == 'es') Lang.es = true; // screenshots in Spanish
  final f = FakeShuttle(onDuty: screen != 'shift' && screen != 'backup', checklistOn: true, role: Uri.base.queryParameters['role'] ?? 'driver', parts: ['parts', 'today', 'summary'].contains(screen))..signedIn = screen != 'signin';
  if (screen == 'backup') f.backupCall = {...FakeShuttle.sampleBackupCall};
  if (screen == 'offer') {
    f.offer = {'id': 5, 'ride_id': 13, 'customer_name': 'Sam Ortiz', 'type': 'pickup', 'address': '410 Baseline Rd', 'passengers': 2, 'seconds_left': 42,
      'scheduled_at': DateTime.now().add(const Duration(minutes: 20)).toUtc().toIso8601String()};
  }
  if (screen == 'arrive') f.rides.first['status'] = 'en_route'; // on the way to Riley: the app notices the van is there
  if (screen == 'here') f.rides.first..['status'] = 'en_route'..['arrived_at'] = DateTime.now().subtract(const Duration(minutes: 2, seconds: 14)).toUtc().toIso8601String();
  final store = MemoryStore()..email = 'dana@drivers.test';
  if (screen != 'signin') store.s = const Session(base: 'https://turaslubtha.com/pinevalley', sid: 'SECRET123');
  final driver = Driver(api: Api(client: f.client), store: store);
  if (screen == 'arrive') Future<void>.delayed(const Duration(seconds: 2), () => driver.checkArrival(const Fix(lat: 40.0105, lng: -105.2702)));
  runApp(TurasDriverApp(driver: driver, startTab: {'rides': 1, 'team': 2, 'desk': 3, 'book': 3, 'me': 4, 'shifts': 4}[screen] ?? 0));
  if (screen == 'parts' || screen == 'summary' || screen == 'offline' || screen == 'report') {
    Future<void>.delayed(const Duration(seconds: 2), () async {
      final nav = navigatorKey.currentState;
      if (nav == null) return;
      if (screen == 'parts') nav.push(MaterialPageRoute<void>(builder: (_) => PartsScreen(driver: driver)));
      if (screen == 'report') nav.push(MaterialPageRoute<void>(builder: (_) => ReportProblemScreen(driver: driver)));
      if (screen == 'summary') {
        final s = await driver.api.shiftSummary();
        if (nav.mounted) await showShiftSummary(nav.context, 'Dana', s);
      }
      if (screen == 'offline') {
        f.offline = true;
        await driver.rideStatus(driver.rides.mine(7).first, 'en_route');
        await driver.refresh(quiet: true);
      }
    });
  }
  if (screen == 'book') {
    Future<void>.delayed(const Duration(seconds: 2), () {
      final nav = navigatorKey.currentState;
      if (nav != null) nav.push(MaterialPageRoute<void>(builder: (_) => BookScreen(driver: driver), fullscreenDialog: true));
    });
  }
  driver.start();
}

class TurasDriverApp extends StatefulWidget {
  const TurasDriverApp({super.key, required this.driver, this.startTab = 0});
  final Driver driver;
  final int startTab;

  @override
  State<TurasDriverApp> createState() => _TurasDriverAppState();
}

class _TurasDriverAppState extends State<TurasDriverApp> with WidgetsBindingObserver {
  Driver get driver => widget.driver;
  int get startTab => widget.startTab;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  // Behind another app or the screen off, on every screen (signing in, not a driver, the
  // main screens): the app rests. On shift it only shares the van's location and listens for
  // new rides. Coming back: the latest right away.
  @override
  void didChangeAppLifecycleState(AppLifecycleState s) {
    final on = s == AppLifecycleState.resumed || s == AppLifecycleState.inactive;
    appAwake.value = on;
    driver.setAwake(on);
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      navigatorKey: navigatorKey,
      title: tr('Turas Driver'),
      debugShowCheckedModeBanner: false,
      theme: turasTheme(Brightness.light),
      darkTheme: turasTheme(Brightness.dark),
      home: ListenableBuilder(
        listenable: driver,
        builder: (context, _) {
          switch (driver.phase) {
            case Phase.starting:
              return const Splash();
            case Phase.signedOut:
              return SignInScreen(driver: driver);
            case Phase.notDriver:
              return NotDriverScreen(driver: driver);
            case Phase.ready:
              return HomeScreen(driver: driver, startTab: startTab);
          }
        },
      ),
    );
  }
}

class Splash extends StatelessWidget {
  const Splash({super.key});
  @override
  Widget build(BuildContext context) => const Scaffold(body: Center(child: BrandMark(size: 34)));
}

class NotDriverScreen extends StatelessWidget {
  const NotDriverScreen({super.key, required this.driver});
  final Driver driver;
  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            const BrandMark(size: 28),
            const SizedBox(height: 24),
            Text(tr('This app is for drivers'), style: Theme.of(context).textTheme.headlineSmall, textAlign: TextAlign.center),
            const SizedBox(height: 8),
            Text(bi('${driver.me?.name ?? 'Your account'} isn’t set up as a driver. Ask a manager to add the driver role, or use the shuttle website for the desk.', '${driver.me?.name ?? 'Tu cuenta'} no está configurada como conductor. Pídele a un gerente que agregue el rol de conductor, o usa el sitio web del servicio para el mostrador.'),
                textAlign: TextAlign.center),
            const SizedBox(height: 24),
            FilledButton(onPressed: driver.signOut, child: Text(tr('Sign out'))),
          ]),
        ),
      ),
    );
  }
}
