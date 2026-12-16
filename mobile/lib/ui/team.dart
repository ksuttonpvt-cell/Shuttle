import 'dart:async';

import 'package:flutter/material.dart';
import '../awake.dart';
import '../i18n.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../driver.dart';
import '../models.dart';
import 'desk.dart';
import 'ride.dart';
import 'theme.dart';

/// The map is the website's team map in a web view. Tests have no web view, so they turn it off.
bool teamMapOn = true;

// The same van colors as the website, so a van is the same color on every screen.
const _vanColors = [Color(0xFFF59E0B), Color(0xFF8B5CF6), Color(0xFF16A34A), Color(0xFF3B82F6), Color(0xFFEC4899), Color(0xFF14B8A6), Color(0xFFEF4444), Color(0xFF84CC16)];
Color vanColor(int id) => _vanColors[id.abs() % _vanColors.length];

const _doing = {
  'free': 'Free',
  'to_pickup': 'On the way to a pick up',
  'to_dropoff': 'On the way to a drop off',
  'with_customer': 'With a customer',
  'has_rides': 'Has rides lined up',
};

String _ago(DateTime? at) {
  if (at == null) return tr('location unknown');
  final m = DateTime.now().difference(at).inMinutes;
  return m < 2 ? tr('just now') : bi('$m min ago', 'hace $m min');
}

/// Team: every van on the map, and a button to call each driver (or the base's own line).
class TeamTab extends StatefulWidget {
  const TeamTab({super.key, required this.driver});
  final Driver driver;
  @override
  State<TeamTab> createState() => _TeamTabState();
}

class _TeamTabState extends State<TeamTab> {
  Team? _team;
  String? _problem;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _load();
    _timer = Timer.periodic(const Duration(seconds: 20), (_) => appAwake.value ? _load() : null);
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final t = await widget.driver.api.team();
      if (mounted) setState(() { _team = t; _problem = null; });
    } catch (_) {
      if (mounted) setState(() => _problem = tr('Couldn’t load your team. Pull down to try again.'));
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = _team;
    final others = t == null ? const <TeamMate>[] : t.drivers.where((x) => !x.me).toList();
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return Column(children: [
      SizedBox(height: MediaQuery.sizeOf(context).height * 0.42, child: teamMapOn ? _TeamMap(driver: widget.driver) : const SizedBox.shrink()),
      Expanded(
        child: RefreshIndicator(
          onRefresh: _load,
          child: ListView(padding: const EdgeInsets.fromLTRB(16, 12, 16, 24), children: [
            Row(children: [
              Text(tr('On shift'), style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
              const Spacer(),
              if (t != null) Text(bi('${t.drivers.length} on shift', '${t.drivers.length} en turno'), style: TextStyle(color: muted)),
            ]),
            const SizedBox(height: 6),
            if (_problem != null) Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Text(_problem!)),
            if (t == null && _problem == null) const Padding(padding: EdgeInsets.all(16), child: Center(child: CircularProgressIndicator())),
            for (final m in others) _row(context, leading: Icon(Icons.airport_shuttle_rounded, color: vanColor(m.id), size: 32),
                title: m.vehicleName == null ? m.name : '${m.name} · ${m.vehicleName}',
                sub: '${tr(_doing[m.doing] ?? '')} · ${_ago(m.at)}', good: m.doing == 'free', phone: m.phone, who: m.name.split(' ').first),
            if (t != null && others.isEmpty) Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Text(tr('Nobody else is on shift right now.'), style: TextStyle(color: muted))),
            if (t != null && t.basePhone != null)
              _row(context,
                  leading: CircleAvatar(backgroundColor: purple, foregroundColor: Colors.white, child: Text(t.baseName.trim().isEmpty ? '?' : t.baseName.trim()[0].toUpperCase())),
                  title: t.baseName.isEmpty ? bi('The ${t.baseWord}', placeEs(t.baseWord)) : t.baseName, sub: bi('The ${t.baseWord}’s line', 'Teléfono ${fromPlaceEs(t.baseWord)}'), phone: t.basePhone, who: t.baseName.isEmpty ? bi('the ${t.baseWord}', placeEs(t.baseWord)) : t.baseName),
            const SizedBox(height: 10),
            Text(tr('Please only call when you’re parked.'), style: TextStyle(color: muted, fontSize: 13)),
          ]),
        ),
      ),
    ]);
  }

  Widget _row(BuildContext context, {required Widget leading, required String title, required String sub, String? phone, required String who, bool good = false}) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(children: [
        SizedBox(width: 44, child: Center(child: leading)),
        const SizedBox(width: 10),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(title, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16), maxLines: 1, overflow: TextOverflow.ellipsis),
            Text(sub, style: TextStyle(color: good ? teal : muted, fontSize: 13)),
          ]),
        ),
        phone == null
            ? Text(tr('No number'), style: TextStyle(color: muted, fontSize: 13))
            : IconButton.filled(tooltip: bi('Call $who', 'Llamar a $who'), onPressed: () => callNumber(phone), icon: const Icon(Icons.call_rounded)),
      ]),
    );
  }
}

/// The website's team map (every van, the open rides, the base), signed in as this driver.
class _TeamMap extends StatefulWidget {
  const _TeamMap({required this.driver});
  final Driver driver;
  @override
  State<_TeamMap> createState() => _TeamMapState();
}

class _TeamMapState extends State<_TeamMap> {
  WebViewController? _web;
  bool _loading = true;
  bool _resting = false;

  // In the background the map page would keep its live line and moving vans going: empty it,
  // and open it again when the app comes back.
  void _awakeChanged() {
    final web = _web;
    if (web == null || !mounted) return;
    if (!appAwake.value && !_resting) {
      _resting = true;
      web.loadRequest(Uri.parse('about:blank'));
    } else if (appAwake.value && _resting) {
      _resting = false;
      setState(() => _loading = true);
      _open(Theme.of(context).brightness == Brightness.dark ? 'dark' : 'light');
    }
  }

  @override
  void initState() {
    super.initState();
    appAwake.addListener(_awakeChanged);
  }

  @override
  void dispose() {
    appAwake.removeListener(_awakeChanged);
    super.dispose();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_web == null) _open(Theme.of(context).brightness == Brightness.dark ? 'dark' : 'light');
  }

  Future<void> _open(String theme) async {
    final web = WebViewController()..setJavaScriptMode(JavaScriptMode.unrestricted);
    _web = web;
    final uri = await signedInPage(widget.driver, '/driver/map?theme=$theme');
    if (uri == null || !mounted) return;
    if (!appAwake.value) {
      _resting = true; // went behind while it was opening: open it when the app comes back
      return;
    }
    web.setNavigationDelegate(NavigationDelegate(
      onPageFinished: (_) => mounted ? setState(() => _loading = false) : null,
      // Only the map page itself; anything else (a phone number, another site) opens outside.
      onNavigationRequest: (req) {
        final u = Uri.tryParse(req.url);
        if (u == null || u.host == uri.host || u.scheme == 'about') return NavigationDecision.navigate; // about:blank: emptied in the background
        openOutside(u);
        return NavigationDecision.prevent;
      },
    ));
    await web.loadRequest(uri);
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final web = _web;
    return Stack(fit: StackFit.expand, children: [
      if (web != null) WebViewWidget(controller: web),
      if (_loading) const Center(child: CircularProgressIndicator()),
    ]);
  }
}
