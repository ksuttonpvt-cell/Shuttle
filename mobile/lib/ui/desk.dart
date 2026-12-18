// The Desk, for managers, service advisors and BDC: every open ride, who's driving it, and the
// drivers. Give a ride to a driver, move it, take it off them, cancel it, call the customer.
// Everything else (booking, people, reports, settings) is in the full site, one tap away.
import 'dart:async';

import 'package:flutter/material.dart';
import '../awake.dart';
import '../i18n.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../driver.dart';
import '../models.dart';
import '../steps.dart';
import 'book.dart';
import 'ride.dart';
import 'theme.dart';

class DeskTab extends StatelessWidget {
  const DeskTab({super.key, required this.driver});
  final Driver driver;

  @override
  Widget build(BuildContext context) {
    final d = driver;
    final me = d.me!;
    final waiting = d.rides.waiting();
    final withDriver = d.rides.rides.where((r) => r.driverId != null).toList();
    final onShift = d.drivers.where((x) => x.onDuty).toList();
    final t = Theme.of(context).textTheme;
    return RefreshIndicator(
      onRefresh: () => d.refresh(quiet: true),
      child: ListView(padding: const EdgeInsets.all(14), children: [
        Row(children: [
          _Count(label: 'Waiting', value: waiting.length, color: waiting.isEmpty ? null : Colors.orange.shade700),
          const SizedBox(width: 8),
          _Count(label: tr('With a driver'), value: withDriver.length),
          const SizedBox(width: 8),
          _Count(label: tr('On shift'), value: onShift.length, color: teal),
        ]),
        const SizedBox(height: 12),
        FilledButton.icon(onPressed: () => openBooking(context, d), icon: const Icon(Icons.add_rounded), label: Text(tr('Book a ride'))),
        const SizedBox(height: 8),
        FilledButton.tonalIcon(
          onPressed: () => openFullSite(context, d, me.home.isEmpty ? (me.isManager ? '/admin' : '/advisor') : me.home),
          icon: const Icon(Icons.open_in_new_rounded),
          label: Text(me.isManager ? tr('Full manager site') : tr('Full advisor desk')),
        ),
        const SizedBox(height: 4),
        Text(tr('People, reports and settings, already signed in.'), textAlign: TextAlign.center, style: t.bodySmall),
        const SizedBox(height: 18),
        _Heading('${tr('WAITING FOR A DRIVER')} (${waiting.length})'),
        if (waiting.isEmpty) _Empty(tr('Every ride has a driver.')),
        for (final r in waiting) _DeskRide(driver: d, ride: r),
        const SizedBox(height: 14),
        _Heading('${tr('WITH A DRIVER')} (${withDriver.length})'),
        if (withDriver.isEmpty) _Empty(tr('No rides in progress.')),
        for (final r in withDriver) _DeskRide(driver: d, ride: r),
        const SizedBox(height: 14),
        _Heading('DRIVERS'),
        if (d.drivers.isEmpty) _Empty(tr('No drivers yet. Add them in the full site under People.')),
        for (final x in d.drivers)
          Card(
            margin: const EdgeInsets.only(bottom: 8),
            child: ListTile(
              leading: Icon(x.onDuty ? Icons.circle : Icons.circle_outlined, size: 14, color: x.onDuty ? teal : null),
              title: Text(x.name, style: const TextStyle(fontWeight: FontWeight.w700)),
              subtitle: Text([
                x.onDuty ? '${tr('On shift')}${x.vehicleName != null ? ' · ${x.vehicleName}' : ''}' : tr('Off shift'),
                if (x.openRides > 0) ridesText(x.openRides),
                if (x.onDuty && x.lastSeen != null) bi('seen ${relative(x.lastSeen, DateTime.now())}', 'visto ${relative(x.lastSeen, DateTime.now())}'),
              ].join(' · ')),
              trailing: (x.phone ?? '').isEmpty ? null : IconButton(tooltip: bi('Call ${x.name.split(' ').first}', 'Llamar a ${x.name.split(' ').first}'), icon: const Icon(Icons.call_rounded), onPressed: () => callNumber(x.phone!)),
            ),
          ),
      ]),
    );
  }
}

class _Count extends StatelessWidget {
  const _Count({required this.label, required this.value, this.color});
  final String label;
  final int value;
  final Color? color;
  @override
  Widget build(BuildContext context) => Expanded(
        child: Card(
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 10),
            child: Column(children: [
              Text('$value', style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w800, color: color)),
              Text(label, style: Theme.of(context).textTheme.bodySmall, textAlign: TextAlign.center),
            ]),
          ),
        ),
      );
}

class _Heading extends StatelessWidget {
  const _Heading(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: Text(text, style: Theme.of(context).textTheme.labelLarge?.copyWith(letterSpacing: 1.2, fontWeight: FontWeight.w800)),
      );
}

class _Empty extends StatelessWidget {
  const _Empty(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Padding(padding: const EdgeInsets.fromLTRB(4, 0, 4, 8), child: Text(text, style: Theme.of(context).textTheme.bodyMedium));
}

class _DeskRide extends StatelessWidget {
  const _DeskRide({required this.driver, required this.ride});
  final Driver driver;
  final Ride ride;
  @override
  Widget build(BuildContext context) {
    final r = ride;
    final s = driver.me!.settings;
    final t = Theme.of(context).textTheme;
    final now = DateTime.now();
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: InkWell(
        borderRadius: BorderRadius.circular(18),
        onTap: () => showDeskRide(context, driver, r),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  Flexible(child: Text(r.customerName, style: t.titleMedium?.copyWith(fontWeight: FontWeight.w800), overflow: TextOverflow.ellipsis)),
                  if (r.urgent) Padding(padding: const EdgeInsets.only(left: 6), child: Icon(Icons.priority_high_rounded, color: Colors.red.shade700, size: 18)),
                  if (r.lang == 'es') Padding(padding: const EdgeInsets.only(left: 6), child: Text('Español', style: t.labelSmall?.copyWith(fontWeight: FontWeight.w800, color: Colors.green.shade800))),
                ]),
                Text('${typeLabel[r.type]} · ${clock(r.scheduledAt)} (${relative(r.scheduledAt, now)}) · ${statusLabel[r.status]}', style: t.bodySmall),
                Text(routeLine(r, s), style: t.bodyMedium, maxLines: 1, overflow: TextOverflow.ellipsis),
                if (r.driverName != null) Text('🚐 ${r.driverName}', style: t.bodySmall),
              ]),
            ),
            if (r.driverId == null)
              FilledButton(
                style: FilledButton.styleFrom(minimumSize: const Size(0, 44)),
                onPressed: driver.busy ? null : () => pickDriver(context, driver, r),
                child: Text(tr('Assign')),
              )
            else
              const Icon(Icons.chevron_right_rounded),
          ]),
        ),
      ),
    );
  }
}

/// Pick a driver for a ride: drivers on shift first.
Future<void> pickDriver(BuildContext context, Driver d, Ride r) async {
  final list = [...d.drivers]..sort((a, b) => a.onDuty == b.onDuty ? a.openRides.compareTo(b.openRides) : (a.onDuty ? -1 : 1));
  final pick = await showModalBottomSheet<int>(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    builder: (c) => SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(bi('Who drives ${r.customerName}?', '¿Quién lleva a ${r.customerName}?'), style: Theme.of(c).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
          const SizedBox(height: 8),
          if (list.isEmpty) Text(tr('No drivers yet.')),
          for (final x in list)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Icon(x.onDuty ? Icons.circle : Icons.circle_outlined, size: 14, color: x.onDuty ? teal : null),
              title: Text(x.name),
              subtitle: Text('${x.onDuty ? '${tr('On shift')}${x.vehicleName != null ? ' · ${x.vehicleName}' : ''}' : tr('Off shift')} · ${ridesText(x.openRides)}'),
              trailing: x.id == r.driverId ? const Icon(Icons.check_rounded) : null,
              onTap: () => Navigator.pop(c, x.id),
            ),
        ]),
      ),
    ),
  );
  if (pick == null || pick == r.driverId || !context.mounted) return;
  final name = d.drivers.firstWhere((x) => x.id == pick).name;
  await tell(context, d.act(() => d.api.assign(r, pick)), ok: '${r.customerName} → $name');
}

/// A ride from the Desk: move it, take it off the driver, cancel it, call or text the customer.
Future<void> showDeskRide(BuildContext context, Driver d, Ride ride) => showModalBottomSheet(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (c) => ListenableBuilder(
        listenable: d,
        builder: (c, _) {
          final r = d.rides.rides.where((x) => x.id == ride.id).firstOrNull;
          if (r == null) return Padding(padding: EdgeInsets.all(24), child: Text(tr('This ride is finished or was cancelled.')));
          final s = d.me!.settings;
          final t = Theme.of(c).textTheme;
          return SafeArea(
            child: SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Text(r.customerName, style: t.headlineSmall?.copyWith(fontWeight: FontWeight.w800)),
                Text('${typeLabel[r.type]} · ${clock(r.scheduledAt)} · ${statusLabel[r.status]}'),
                const SizedBox(height: 4),
                Text(routeLine(r, s), style: t.titleMedium),
                if ((r.notes ?? '').isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text(r.notes!)),
                const SizedBox(height: 10),
                Text(r.driverName == null ? tr('No driver yet') : '${tr('Driver')}: ${r.driverName}', style: const TextStyle(fontWeight: FontWeight.w700)),
                const SizedBox(height: 12),
                FilledButton.icon(
                  onPressed: d.busy ? null : () => pickDriver(c, d, r),
                  icon: const Icon(Icons.airport_shuttle_rounded),
                  label: Text(r.driverId == null ? tr('Assign a driver') : tr('Move to another driver')),
                ),
                if (r.driverId != null && r.status == 'assigned') ...[
                  const SizedBox(height: 8),
                  OutlinedButton(
                    onPressed: d.busy ? null : () => tell(c, d.act(() => d.api.assign(r, null)), ok: tr('Back to waiting for a driver.')),
                    child: Text(tr('Take off the driver')),
                  ),
                ],
                if ((r.customerPhone ?? '').isNotEmpty && (s.canCall || s.canText)) ...[
                  const SizedBox(height: 8),
                  Row(children: [
                    if (s.canCall) Expanded(child: OutlinedButton.icon(onPressed: () => callCustomer(c, d, r), icon: const Icon(Icons.call_rounded), label: Text(tr('Call')))),
                    if (s.canCall && s.canText) const SizedBox(width: 8),
                    if (s.canText) Expanded(child: OutlinedButton.icon(onPressed: () => textCustomer(c, d, r), icon: const Icon(Icons.sms_rounded), label: Text(tr('Text')))),
                  ]),
                ],
                const SizedBox(height: 8),
                TextButton(onPressed: () => cancelRide(c, d, r), child: Text(tr('Cancel ride'), style: TextStyle(color: Theme.of(c).colorScheme.error))),
              ]),
            ),
          );
        },
      ),
    );

/// Signs the app's web views in as this person, for a page at this business. Null when signed out.
Future<Uri?> signedInPage(Driver d, String path) async {
  final session = d.api.session;
  if (session == null) return null;
  final uri = Uri.parse(d.api.pageUrl(path));
  final prefix = Uri.parse(session.base).path;
  await WebViewCookieManager().setCookie(WebViewCookie(name: 'sid', value: session.sid, domain: uri.host, path: prefix.isEmpty ? '/' : prefix));
  return uri;
}

/// The full website for this business, inside the app and already signed in.
Future<void> openFullSite(BuildContext context, Driver d, String path) async {
  final uri = await signedInPage(d, path);
  if (uri == null || !context.mounted) return;
  await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => FullSiteScreen(url: uri, title: d.me?.settings.businessName ?? 'Turas Lúbtha')));
  d.refresh(quiet: true);
}

class FullSiteScreen extends StatefulWidget {
  const FullSiteScreen({super.key, required this.url, required this.title});
  final Uri url;
  final String title;
  @override
  State<FullSiteScreen> createState() => _FullSiteScreenState();
}

class _FullSiteScreenState extends State<FullSiteScreen> {
  late final WebViewController _web;
  int _progress = 0;
  Timer? _restSoon;
  Uri? _restingAt; // the page it was on, while emptied in the background

  // Two minutes in the background: empty the page so its live line and maps stop (a form being
  // typed survives a quick switch to another app). Back in front: the same page again.
  void _awakeChanged() {
    _restSoon?.cancel();
    if (!appAwake.value) {
      _restSoon = Timer(const Duration(minutes: 2), () async {
        if (!mounted || appAwake.value || _restingAt != null) return;
        final at = await _web.currentUrl();
        _restingAt = Uri.tryParse(at ?? '') ?? widget.url;
        await _web.loadRequest(Uri.parse('about:blank'));
      });
    } else if (_restingAt != null) {
      final at = _restingAt!;
      _restingAt = null;
      _web.loadRequest(at.host == widget.url.host ? at : widget.url);
    }
  }

  @override
  void dispose() {
    _restSoon?.cancel();
    appAwake.removeListener(_awakeChanged);
    super.dispose();
  }

  @override
  void initState() {
    super.initState();
    appAwake.addListener(_awakeChanged);
    _web = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setNavigationDelegate(NavigationDelegate(
        onProgress: (p) => mounted ? setState(() => _progress = p) : null,
        // Links to other sites (maps, phone, texts) open in their own apps.
        onNavigationRequest: (req) {
          final u = Uri.tryParse(req.url);
          if (u == null || u.host == widget.url.host || u.scheme == 'about') return NavigationDecision.navigate; // about:blank: emptied in the background
          openOutside(u);
          return NavigationDecision.prevent;
        },
      ))
      ..loadRequest(widget.url);
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        if (await _web.canGoBack()) {
          await _web.goBack();
        } else if (context.mounted) {
          Navigator.of(context).pop();
        }
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(widget.title),
          actions: [IconButton(tooltip: tr('Reload'), onPressed: () => _web.reload(), icon: const Icon(Icons.refresh_rounded))],
          bottom: _progress < 100 ? PreferredSize(preferredSize: const Size.fromHeight(3), child: LinearProgressIndicator(value: _progress / 100)) : null,
        ),
        body: WebViewWidget(controller: _web),
      ),
    );
  }
}
