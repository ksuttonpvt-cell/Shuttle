import 'package:flutter/material.dart';
import '../awake.dart';
import '../i18n.dart';
import 'package:geolocator/geolocator.dart';

import '../driver.dart';
import '../models.dart';
import '../steps.dart';
import 'checklist.dart';
import 'me_cards.dart';
import 'crew.dart';
import 'desk.dart';
import 'ride.dart';
import 'parts.dart';
import 'shift.dart';
import 'team.dart';
import 'theme.dart';
import 'tips.dart';
import 'update.dart';

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key, required this.driver, this.startTab = 0});
  final Driver driver;
  final int startTab;
  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> with WidgetsBindingObserver {
  late int _tab = widget.startTab;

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

  // Behind another app or the screen off: the app rests (on shift it only shares the van's
  // location and listens for new rides). Coming back: the latest right away.
  @override
  void didChangeAppLifecycleState(AppLifecycleState s) {
    final on = s == AppLifecycleState.resumed || s == AppLifecycleState.inactive;
    appAwake.value = on;
    widget.driver.setAwake(on);
  }

  @override
  Widget build(BuildContext context) {
    final d = widget.driver;
    final me = d.me;
    if (me == null) return _CantReach(driver: d);
    final mineCount = d.rides.mine(me.id).length;
    final waitingCount = d.rides.waiting().length;
    // Drivers (and managers, who can drive): Today, Rides and Team. Managers and advisors: the Desk.
    final tabs = <(Widget, NavigationDestination)>[
      if (me.canDrive) (TodayTab(driver: d), NavigationDestination(icon: const Icon(Icons.today_outlined), selectedIcon: Icon(Icons.today), label: tr('Today'))),
      if (me.canDrive)
        (RidesTab(driver: d), NavigationDestination(icon: Badge(isLabelVisible: mineCount > 0, label: Text('$mineCount'), child: const Icon(Icons.list_alt_outlined)), selectedIcon: const Icon(Icons.list_alt), label: tr('Rides'))),
      if (me.canDrive)
        (TeamTab(driver: d), NavigationDestination(icon: const Icon(Icons.groups_outlined), selectedIcon: Icon(Icons.groups), label: tr('Team'))),
      if (me.canDesk)
        (DeskTab(driver: d), NavigationDestination(icon: Badge(isLabelVisible: waitingCount > 0, label: Text('$waitingCount'), child: const Icon(Icons.dashboard_outlined)), selectedIcon: const Icon(Icons.dashboard), label: tr('Desk'))),
      (MeTab(driver: d), NavigationDestination(icon: const Icon(Icons.person_outline), selectedIcon: Icon(Icons.person), label: tr('Me'))),
    ];
    final tab = _tab.clamp(0, tabs.length - 1);
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 16,
        title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(me.settings.businessName, style: const TextStyle(fontWeight: FontWeight.w800)),
          Text(me.canDrive ? (me.onDuty ? tr('On shift') : tr('Off shift')) : me.roleName, style: TextStyle(fontSize: 13, color: me.onDuty ? teal : Theme.of(context).colorScheme.onSurfaceVariant, fontWeight: FontWeight.w600)),
        ]),
        actions: [IconButton(tooltip: tr('Refresh'), onPressed: () => d.refresh(quiet: true), icon: const Icon(Icons.refresh_rounded))],
      ),
      body: Column(children: [
        // No signal: what's shown is the phone's copy, and taps are saved to send later.
        if (d.offline || d.outbox.items.isNotEmpty)
          Padding(padding: const EdgeInsets.fromLTRB(14, 10, 14, 0), child: OfflineNote(driver: d, savedFrom: d.savedCopyFrom))
        else if (d.problem != null)
          MaterialBanner(
            content: Text(d.problem!),
            leading: const Icon(Icons.wifi_off_rounded),
            actions: [TextButton(onPressed: () => d.refresh(quiet: true), child: Text(tr('Try again')))],
          ),
        if (d.notSent.isNotEmpty || d.justSent > 0)
          MaterialBanner(
            leading: Icon(d.notSent.isEmpty ? Icons.cloud_done_rounded : Icons.error_outline_rounded),
            content: Text(d.notSent.isEmpty
                ? bi('Back online: ${d.justSent} saved tap${d.justSent == 1 ? '' : 's'} sent.', 'De nuevo en línea: se ${d.justSent == 1 ? 'envió 1 acción guardada' : 'enviaron ${d.justSent} acciones guardadas'}.')
                : bi('Couldn’t send ${d.notSent.join('; ')}. The shuttle’s version is shown.', 'No se pudo enviar: ${d.notSent.join('; ')}. Se muestra lo que tiene el sistema.')),
            actions: [TextButton(onPressed: d.dismissNotSent, child: Text(tr('OK')))],
          ),
        UpdateBanner(driver: d),
        Expanded(child: tabs[tab].$1),
      ]),
      bottomNavigationBar: NavigationBar(
        selectedIndex: tab,
        onDestinationSelected: (i) => setState(() => _tab = i),
        destinations: [for (final t in tabs) t.$2],
      ),
    );
  }
}

class _CantReach extends StatelessWidget {
  const _CantReach({required this.driver});
  final Driver driver;
  @override
  Widget build(BuildContext context) => Scaffold(
        body: SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              const BrandMark(size: 26, sub: 'Driver'),
              const SizedBox(height: 28),
              Text(driver.problem ?? 'Connecting…', textAlign: TextAlign.center),
              const SizedBox(height: 16),
              FilledButton(onPressed: () => driver.refresh(quiet: true), child: Text(tr('Try again'))),
              TextButton(onPressed: driver.signOut, child: Text(tr('Sign out'))),
            ]),
          ),
        ),
      );
}

// ---------- Today ----------

class TodayTab extends StatelessWidget {
  const TodayTab({super.key, required this.driver});
  final Driver driver;
  @override
  Widget build(BuildContext context) {
    final d = driver;
    final me = d.me!;
    final next = nextRide(d.rides, me.id, onDuty: me.onDuty);
    final mine = d.rides.mine(me.id);
    return RefreshIndicator(
      onRefresh: () => d.refresh(quiet: true),
      child: ListView(padding: const EdgeInsets.all(14), children: [
        if (me.settings.on('backup')) BackupCallCard(driver: d),
        if (!me.onDuty) StartShiftCard(driver: d),
        if (me.onDuty && me.settings.on('breaks')) BreakCard(driver: d),
        if (me.settings.partsOn) PartsBanner(driver: d),
        if (d.offer != null) ...[OfferCard(driver: d, offer: d.offer!), const SizedBox(height: 12)],
        if (me.onDuty && next != null) NextStopCard(key: ValueKey(next.id), driver: d, ride: next),
        if (me.onDuty && next == null)
          Card(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Column(children: [
                Icon(Icons.check_circle_outline_rounded, size: 48, color: teal),
                const SizedBox(height: 8),
                Text(tr('No rides right now'), style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
                const SizedBox(height: 4),
                Text(tr('New rides show up here, and your phone buzzes.'), textAlign: TextAlign.center),
              ]),
            ),
          ),
        if (me.onDuty && mine.length > 1) ...[
          const SizedBox(height: 18),
          Text(tr('AFTER THAT'), style: Theme.of(context).textTheme.labelLarge?.copyWith(letterSpacing: 1.2, fontWeight: FontWeight.w800)),
          const SizedBox(height: 8),
          for (final r in mine.where((r) => r.id != next?.id)) Padding(padding: const EdgeInsets.only(bottom: 8), child: RideTile(driver: d, ride: r)),
        ],
        const SizedBox(height: 18),
        const SafetyNote(),
      ]),
    );
  }
}

class SafetyNote extends StatelessWidget {
  const SafetyNote({super.key});
  @override
  Widget build(BuildContext context) => Text(
        tr('Pull over before you tap. Navigation and the van’s location keep working while you drive.'),
        textAlign: TextAlign.center,
        style: Theme.of(context).textTheme.bodySmall,
      );
}

class StartShiftCard extends StatefulWidget {
  const StartShiftCard({super.key, required this.driver});
  final Driver driver;
  @override
  State<StartShiftCard> createState() => _StartShiftCardState();
}

class _StartShiftCardState extends State<StartShiftCard> {
  List<Vehicle>? _vans;
  int? _pick;
  String? _error;
  PlannedShift? _today; // my shift today on the manager's schedule

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final all = await widget.driver.api.vehicles();
      final vans = all.where((v) => v.usable).toList();
      PlannedShift? today;
      try {
        today = (await widget.driver.api.mySchedule()).todays;
      } catch (_) {/* an older shuttle: no schedule */}
      if (!mounted) return;
      setState(() {
        _vans = vans;
        _today = today;
        final free = vans.where((v) => v.driverId == null || v.driverId == widget.driver.me?.id);
        final planned = free.where((v) => v.id == today?.vehicleId);
        _pick = widget.driver.me?.vehicleId ?? (planned.isNotEmpty ? planned.first.id : free.length == 1 ? free.first.id : null);
      });
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    }
  }

  // The pre-shift checklist first (when the manager turned it on), then on shift.
  Future<void> _start() async {
    final d = widget.driver;
    final van = _vans!.firstWhere((v) => v.id == _pick);
    if (!await preShiftCheck(context, d, van)) return;
    if (mounted) await tell(context, d.startShift(van.id));
  }

  @override
  Widget build(BuildContext context) {
    final d = widget.driver;
    final t = Theme.of(context).textTheme;
    final vans = _vans;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(18),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(tr('Start your shift'), style: t.headlineSmall?.copyWith(fontWeight: FontWeight.w800)),
          const SizedBox(height: 4),
          Text(tr("Pick the van you're driving. New rides come to you once you're on shift.")),
          if (_today != null) ...[
            const SizedBox(height: 12),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: BoxDecoration(color: teal.withValues(alpha: .14), borderRadius: BorderRadius.circular(12)),
              child: Row(children: [
                const Icon(Icons.event_available_rounded, color: teal),
                const SizedBox(width: 10),
                Expanded(child: Text(bi('Your shift today: ${_today!.hours}${_today!.vehicleName != null ? ' in ${_today!.vehicleName}' : ''}${_today!.note != null ? ' · ${_today!.note}' : ''}', 'Tu turno de hoy: ${_today!.hours}${_today!.vehicleName != null ? ' en ${_today!.vehicleName}' : ''}${_today!.note != null ? ' · ${_today!.note}' : ''}'), style: const TextStyle(fontWeight: FontWeight.w600))),
              ]),
            ),
          ],
          const SizedBox(height: 16),
          if (_error != null) Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
          if (vans == null && _error == null) const Center(child: Padding(padding: EdgeInsets.all(8), child: CircularProgressIndicator())),
          if (vans != null && vans.isEmpty) Text(tr('No vans are set up yet. Ask a manager to add one.')),
          if (vans != null && vans.isNotEmpty)
            DropdownButtonFormField<int>(
              initialValue: _pick,
              isExpanded: true,
              decoration: InputDecoration(labelText: tr('Van')),
              items: [
                for (final v in vans)
                  DropdownMenuItem(
                    value: v.id,
                    enabled: v.driverId == null || v.driverId == d.me!.id,
                    child: Text(bi('${v.name}${v.seats != null ? ' · ${v.seats} seats' : ''}${v.driverName != null && v.driverId != d.me!.id ? ' · ${v.driverName} has it' : ''}', '${v.name}${v.seats != null ? ' · ${v.seats} asientos' : ''}${v.driverName != null && v.driverId != d.me!.id ? ' · la tiene ${v.driverName}' : ''}')),
                  ),
              ],
              onChanged: (v) => setState(() => _pick = v),
            ),
          const SizedBox(height: 16),
          FilledButton.icon(
            onPressed: d.busy || _pick == null ? null : _start,
            icon: const Icon(Icons.play_arrow_rounded),
            label: Text(tr('Start shift')),
          ),
          const SizedBox(height: 8),
          Text(tr('While you’re on shift, the app shares the van’s location with the desk and your customers, even with the screen off. It stops when you end your shift.'), style: t.bodySmall),
        ]),
      ),
    );
  }
}

// ---------- Rides ----------

class RidesTab extends StatefulWidget {
  const RidesTab({super.key, required this.driver});
  final Driver driver;
  @override
  State<RidesTab> createState() => _RidesTabState();
}

class _RidesTabState extends State<RidesTab> {
  final Set<int> _picked = {}; // waiting rides ticked to take together
  static const _order = {'onboard': 0, 'en_route': 1, 'assigned': 2};

  /// The driver's own rides stacked in the order they'll do them: on board first, then on the
  /// way, then the rest in queue order.
  List<Ride> _run(List<Ride> mine) {
    final idx = {for (var i = 0; i < mine.length; i++) mine[i].id: i};
    return [...mine]..sort((a, b) => (_order[a.status] ?? 3).compareTo(_order[b.status] ?? 3) != 0
        ? (_order[a.status] ?? 3).compareTo(_order[b.status] ?? 3)
        : idx[a.id]!.compareTo(idx[b.id]!));
  }

  Future<void> _takePicked(Driver d) async {
    final picked = d.rides.waiting().where((r) => _picked.contains(r.id)).toList();
    if (picked.isEmpty) return;
    final m = ScaffoldMessenger.of(context);
    final err = await d.act(() async {
      for (final r in picked) {
        await d.api.take(r, d.me!.id);
      }
    });
    if (!mounted) return;
    setState(_picked.clear);
    m.showSnackBar(SnackBar(content: Text(err ?? bi('Taken: ${picked.map((r) => r.firstName).join(', ')}. They’re in your run, in pick-up order.', 'Tomados: ${picked.map((r) => r.firstName).join(', ')}. Ya están en tu ruta, en orden para recoger.'))));
  }

  @override
  Widget build(BuildContext context) {
    final d = widget.driver;
    final me = d.me!;
    final t = Theme.of(context).textTheme;
    final run = _run(d.rides.mine(me.id));
    final waiting = d.rides.waiting();
    _picked.removeWhere((id) => !waiting.any((r) => r.id == id)); // taken by someone else, or cancelled
    final canTake = me.canDrive && me.onDuty;
    return Stack(children: [
      RefreshIndicator(
        onRefresh: () => d.refresh(quiet: true),
        child: ListView(padding: EdgeInsets.fromLTRB(14, 14, 14, _picked.isEmpty ? 14 : 96), children: [
          Text('${tr('Your run')} (${run.length})', style: t.titleMedium?.copyWith(fontWeight: FontWeight.w800)),
          const SizedBox(height: 6),
          if (run.isEmpty)
            Padding(padding: EdgeInsets.fromLTRB(4, 4, 4, 16), child: Text(tr('No rides yet. Take some from the list below.')))
          else
            for (final (i, r) in run.indexed) Padding(padding: const EdgeInsets.only(bottom: 8), child: RideTile(driver: d, ride: r, number: i + 1)),
          const SizedBox(height: 12),
          Row(children: [
            Expanded(child: Text('${tr('Waiting for a driver')} (${waiting.length})', style: t.titleMedium?.copyWith(fontWeight: FontWeight.w800))),
            if (canTake && waiting.length > 1)
              TextButton(
                onPressed: () => setState(() => _picked.length == waiting.length ? _picked.clear() : _picked.addAll(waiting.map((r) => r.id))),
                child: Text(_picked.length == waiting.length ? tr('Clear') : tr('Pick all')),
              ),
          ]),
          if (canTake && waiting.isNotEmpty) Padding(padding: const EdgeInsets.only(bottom: 6), child: Text(tr('Tick the customers you’ll pick up, then take them together.'), style: t.bodySmall)),
          if (!canTake && waiting.isNotEmpty && me.canDrive) Padding(padding: const EdgeInsets.only(bottom: 6), child: Text(tr('Start your shift to take rides.'), style: t.bodySmall)),
          if (waiting.isEmpty) Padding(padding: EdgeInsets.all(24), child: Text(tr('No rides are waiting for a driver.'), textAlign: TextAlign.center)),
          for (final r in waiting)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: RideTile(
                driver: d,
                ride: r,
                selected: canTake ? _picked.contains(r.id) : null,
                onSelect: canTake ? (v) => setState(() => v ? _picked.add(r.id) : _picked.remove(r.id)) : null,
              ),
            ),
        ]),
      ),
      if (_picked.isNotEmpty)
        Positioned(
          left: 14,
          right: 14,
          bottom: 14,
          child: FilledButton.icon(
            onPressed: d.busy ? null : () => _takePicked(d),
            icon: const Icon(Icons.playlist_add_check_rounded),
            label: Text(bi('Take ${_picked.length} ride${_picked.length == 1 ? '' : 's'}', 'Tomar ${_picked.length} viaje${_picked.length == 1 ? '' : 's'}')),
          ),
        ),
    ]);
  }
}

// ---------- Me ----------

class MeTab extends StatelessWidget {
  const MeTab({super.key, required this.driver});
  final Driver driver;
  @override
  Widget build(BuildContext context) {
    final d = driver;
    final me = d.me!;
    final t = Theme.of(context).textTheme;
    return ListView(padding: const EdgeInsets.all(14), children: [
      Card(
        child: Padding(
          padding: const EdgeInsets.all(18),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(me.name, style: t.headlineSmall?.copyWith(fontWeight: FontWeight.w800)),
            Text('${me.roleName} · ${me.settings.businessName}'),
            const SizedBox(height: 12),
            Row(children: [
              Icon(me.onDuty ? Icons.circle : Icons.circle_outlined, size: 12, color: me.onDuty ? teal : null),
              const SizedBox(width: 8),
              Text(me.onDuty ? tr('On shift') : tr('Off shift'), style: const TextStyle(fontWeight: FontWeight.w700)),
            ]),
            if (me.onDuty) ...[
              const SizedBox(height: 16),
              OutlinedButton.icon(
                onPressed: d.busy ? null : () => endShiftFlow(context, d),
                icon: const Icon(Icons.stop_rounded),
                label: Text(tr('End shift')),
              ),
            ],
          ]),
        ),
      ),
      LanguageCard(driver: d),
      if (me.onDuty && me.settings.on('fuel')) FuelButton(driver: d),
      if (me.settings.on('schedule')) MyShiftsCard(driver: d),
      if (me.settings.on('incidents')) ProblemCard(driver: d),
      if (me.canDrive) PhotoCard(driver: d),
      if (me.canDrive && me.settings.on('timesheets')) HoursCard(driver: d),
      if (me.canDrive && me.settings.on('tips')) TipCard(driver: d),
      if (me.canDrive) VoiceCard(driver: d),
      if (me.canDrive) NavAppCard(driver: d),
      const SizedBox(height: 12),
      Card(
        child: Column(children: [
          ListTile(
            leading: Icon(d.tracker.running ? Icons.location_on_rounded : Icons.location_off_outlined, color: d.tracker.running ? teal : null),
            title: Text(tr('Van location')),
            subtitle: Text(d.tracker.status ?? (d.tracker.running ? tr('Sharing while you’re on shift') : tr('Off: starts with your shift'))),
            trailing: d.tracker.status != null ? TextButton(onPressed: Geolocator.openAppSettings, child: Text(tr('Settings'))) : null,
          ),
          const Divider(height: 1),
          ListTile(
            leading: const Icon(Icons.update_rounded),
            title: Text(tr('Last update')),
            subtitle: Text(d.lastUpdate == null ? '—' : clock(d.lastUpdate)),
          ),
          const Divider(height: 1),
          VersionTile(driver: d),
        ]),
      ),
      const SizedBox(height: 12),
      OutlinedButton.icon(onPressed: d.signOut, icon: const Icon(Icons.logout_rounded), label: Text(tr('Sign out'))),
      const SizedBox(height: 24),
      const Center(child: BrandMark(size: 16, sub: 'Driver')),
    ]);
  }
}
