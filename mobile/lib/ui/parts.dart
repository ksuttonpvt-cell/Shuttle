// Parts runs, built into the app.
//
// - A banner on Today when there's a parts run to drive, stops out with this driver, or the parts
//   counter asking for a hand. It opens the Parts run screen.
// - Parts run: today's runs (Leave now / Back at the shop), the stops in order with about when
//   you'll get there, a check list for each stop, the phone's camera for the proof photo, the
//   receiver's name and (if the shop needs it) a signature, cores picked up, and Couldn't deliver.
// - With no signal, a delivery is saved (photo and all) and sent when the signal is back; the stop
//   is shown as done straight away.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import '../awake.dart';
import '../i18n.dart';
import 'package:image_picker/image_picker.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../driver.dart';
import '../models.dart';
import '../steps.dart';
import 'ride.dart';
import 'theme.dart';

const amber = Color(0xFFF59E0B);

/// Takes the proof-of-delivery photo (the phone's camera, made small enough to send quickly).
/// Tests and the demo swap it for a pretend camera.
Future<Uint8List?> Function() takePartsPhoto = () async {
  final f = await ImagePicker().pickImage(source: ImageSource.camera, maxWidth: 1280, maxHeight: 1280, imageQuality: 70);
  return f == null ? null : await f.readAsBytes();
};

class PartsBanner extends StatefulWidget {
  const PartsBanner({super.key, required this.driver});
  final Driver driver;
  @override
  State<PartsBanner> createState() => _PartsBannerState();
}

class _PartsBannerState extends State<PartsBanner> {
  ({int stops, int runs, int asks})? _s;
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
      final s = await widget.driver.api.partsSummary();
      if (mounted) setState(() => _s = s);
    } catch (_) {
      // Not this business, or no signal: keep what we had.
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = _s;
    if (s == null || (s.stops == 0 && s.runs == 0 && s.asks == 0)) return const SizedBox.shrink();
    final asks = s.asks > 0;
    final title = asks ? tr('Parts needs a hand') : tr('Parts run');
    final sub = asks ? tr('A part to drop on your way') : s.stops > 0 ? bi('${s.stops} stop${s.stops == 1 ? '' : 's'} to deliver', '${s.stops} parada${s.stops == 1 ? '' : 's'} por entregar') : tr('You have a run today');
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Card(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18), side: const BorderSide(color: amber, width: 2)),
        child: InkWell(
          borderRadius: BorderRadius.circular(18),
          onTap: () => _open(context),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 14, 12, 14),
            child: Row(children: [
              const Icon(Icons.inventory_2_rounded, color: amber, size: 32),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(title, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 17)),
                  Text(sub),
                ]),
              ),
              const SizedBox(width: 8),
              FilledButton(
                style: FilledButton.styleFrom(minimumSize: const Size(96, 52)),
                onPressed: () => _open(context),
                child: Text(asks ? tr('See it') : tr('Open')),
              ),
            ]),
          ),
        ),
      ),
    );
  }

  Future<void> _open(BuildContext context) async {
    await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => PartsScreen(driver: widget.driver)));
    _load();
  }
}

class PartsScreen extends StatefulWidget {
  const PartsScreen({super.key, required this.driver});
  final Driver driver;
  @override
  State<PartsScreen> createState() => _PartsScreenState();
}

class _PartsScreenState extends State<PartsScreen> {
  PartsDay? _day;
  Map<String, dynamic>? _raw;
  DateTime? _savedCopy; // showing the copy kept on the phone (no signal)
  String? _error;
  Timer? _timer;
  final Map<int, Set<int>> _ticked = {}; // shop → tickets ticked at that stop

  Driver get d => widget.driver;
  String get _key => 'parts:${d.api.session?.base}';

  @override
  void initState() {
    super.initState();
    d.addListener(_changed);
    _load();
    _timer = Timer.periodic(const Duration(seconds: 20), (_) => appAwake.value ? _load() : null);
  }

  @override
  void dispose() {
    d.removeListener(_changed);
    _timer?.cancel();
    super.dispose();
  }

  void _changed() {
    if (mounted) setState(() {});
  }

  Future<void> _load() async {
    try {
      final j = await d.api.get('/api/parts/driver');
      unawaited(d.local.write(_key, jsonEncode(j)));
      _use(j, null);
    } on ApiError catch (e) {
      if (e.noSignal && _day == null) {
        final raw = await d.local.read(_key);
        if (raw != null) {
          _use((jsonDecode(raw) as Map).cast<String, dynamic>(), DateTime.now());
          return;
        }
      }
      if (mounted) setState(() => _error = e.message);
    }
  }

  void _use(Map<String, dynamic> j, DateTime? saved) {
    // Deliveries still waiting to be sent: those stops are done, as far as this screen goes.
    final pending = {for (final p in d.outbox.items.where((p) => p.path == '/api/parts/driver/deliver' || p.path == '/api/parts/driver/fail')) ...((p.body['ticket_ids'] as List?) ?? const []).map((e) => (e as num).toInt())};
    if (pending.isNotEmpty) {
      final stops = ((j['stops'] as List?) ?? const []).cast<Map>();
      for (final s in stops) {
        (s['tickets'] as List).removeWhere((t) => pending.contains((t as Map)['id']));
      }
      stops.removeWhere((s) => (s['tickets'] as List).isEmpty);
    }
    if (!mounted) return;
    setState(() {
      _raw = j;
      _day = PartsDay.fromJson(j);
      _savedCopy = saved;
      _error = null;
      for (final s in _day!.stops) {
        _ticked.putIfAbsent(s.shop.id, () => s.tickets.map((t) => t.id).toSet());
        _ticked[s.shop.id]!.removeWhere((id) => !s.tickets.any((t) => t.id == id));
      }
    });
  }

  /// A stop delivered (or given back) while saved for later: take it off this screen now.
  void _dropStop(int shopId) {
    final raw = _raw; if (raw == null) return;
    ((raw['stops'] as List?) ?? const []).removeWhere((s) => ((s as Map)['shop'] as Map)['id'] == shopId);
    unawaited(d.local.write(_key, jsonEncode(raw)));
    _use(raw, _savedCopy);
  }

  Future<void> _run(PartsRun r, bool start) async {
    final err = await d.act(() => d.api.post('/api/parts/driver/runs/${r.id}/${start ? 'start' : 'finish'}', {}));
    if (mounted) say(context, err ?? (start ? tr('On your way. The shops can see you’re coming.') : tr('Run finished. Thanks!')));
    await _load();
  }

  Future<void> _answer(PartsAsk a, bool take) async {
    final err = await d.act(() => d.api.post('/api/parts/help/${a.id}/${take ? 'take' : 'pass'}', {}));
    if (mounted) say(context, err ?? (take ? tr('It’s yours: it’s now a stop below.') : tr('OK, maybe next time.')));
    await _load();
  }

  Future<void> _deliver(PartsStop s) async {
    final ids = (_ticked[s.shop.id] ?? {}).toList();
    if (ids.isEmpty) return say(context, tr('Tick the parts you’re leaving here.'));
    final day = _day!;
    final done = await Navigator.of(context).push<String>(MaterialPageRoute(
      fullscreenDialog: true,
      builder: (_) => DeliverScreen(driver: d, stop: s, ticketIds: ids, photoNeeded: day.photo, onSaved: () => _dropStop(s.shop.id)),
    ));
    if (done != null && mounted) say(context, done);
    await _load();
  }

  Future<void> _fail(PartsStop s) async {
    final reason = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (c) => SafeArea(
        child: ListView(shrinkWrap: true, padding: const EdgeInsets.fromLTRB(16, 0, 16, 16), children: [
          Text(bi("Couldn't deliver to ${s.shop.name}", 'No se pudo entregar en ${s.shop.name}'), style: Theme.of(c).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
          const SizedBox(height: 4),
          Text(tr('The parts go back to the counter for another run.')),
          const SizedBox(height: 12),
          for (final r in _day!.failReasons)
            Padding(padding: const EdgeInsets.only(bottom: 8), child: OutlinedButton(onPressed: () => Navigator.pop(c, r), child: Text(tr(r)))),
        ]),
      ),
    );
    if (reason == null) return;
    final err = await d.send(bi("${s.shop.name}: couldn't deliver", '${s.shop.name}: no se pudo entregar'), 'POST', '/api/parts/driver/fail', {'ticket_ids': s.tickets.map((t) => t.id).toList(), 'reason': reason},
        whenSaved: () => _dropStop(s.shop.id));
    if (mounted) say(context, err ?? bi('Back to the counter: $reason.', 'Regresa al mostrador: ${tr(reason)}.'));
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    final day = _day;
    final t = Theme.of(context).textTheme;
    return Scaffold(
      appBar: AppBar(title: Text(tr('Parts run'), style: TextStyle(fontWeight: FontWeight.w800))),
      body: day == null
          ? Center(child: _error == null ? const CircularProgressIndicator() : Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center)))
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(padding: const EdgeInsets.all(14), children: [
                if (_savedCopy != null || d.outbox.items.isNotEmpty) OfflineNote(driver: d, savedFrom: _savedCopy),
                for (final r in day.runs.where((r) => r.finishedAt == null)) _RunCard(run: r, stopsLeft: day.stops.length, busy: d.busy, onGo: () => _run(r, true), onDone: () => _run(r, false)),
                for (final a in day.asks) _AskCard(ask: a, busy: d.busy, onAnswer: (take) => _answer(a, take)),
                if (day.stops.isEmpty && day.asks.isEmpty)
                  Card(child: Padding(padding: const EdgeInsets.all(24), child: Column(children: [
                    const Icon(Icons.check_circle_outline_rounded, size: 48, color: teal),
                    const SizedBox(height: 8),
                    Text(tr('No parts stops right now'), style: t.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
                    const SizedBox(height: 4),
                    Text(tr('When your run leaves, its stops show here in order.'), textAlign: TextAlign.center),
                  ]))),
                for (final (i, s) in day.stops.indexed)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: i == 0
                        ? _StopCard(stop: s, ticked: _ticked[s.shop.id] ?? {}, busy: d.busy, onTick: (id, v) => setState(() => v ? _ticked[s.shop.id]!.add(id) : _ticked[s.shop.id]!.remove(id)),
                            onDeliver: () => _deliver(s), onFail: () => _fail(s))
                        : _LaterStop(stop: s, number: i + 1),
                  ),
                const SizedBox(height: 8),
                Text(tr('Pull over before you tap.'), textAlign: TextAlign.center, style: t.bodySmall),
              ]),
            ),
    );
  }
}

class _RunCard extends StatelessWidget {
  const _RunCard({required this.run, required this.stopsLeft, required this.busy, required this.onGo, required this.onDone});
  final PartsRun run;
  final int stopsLeft;
  final bool busy;
  final VoidCallback onGo;
  final VoidCallback onDone;
  @override
  Widget build(BuildContext context) {
    final hm = run.leaveAt.split(':').map((x) => int.tryParse(x) ?? 0).toList();
    final leave = hm.length == 2 ? clock(DateTime(2000, 1, 1, hm[0], hm[1])) : run.leaveAt;
    final out = run.startedAt != null;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              const Icon(Icons.local_shipping_rounded, color: amber),
              const SizedBox(width: 8),
              Expanded(child: Text('$leave ${run.name}', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 18))),
              Chip(label: Text(out ? bi('Out since ${clock(run.startedAt)}', 'Fuera desde las ${clock(run.startedAt)}') : tr('Not left yet')), visualDensity: VisualDensity.compact),
            ]),
            const SizedBox(height: 10),
            if (!out)
              FilledButton.icon(onPressed: busy ? null : onGo, icon: const Icon(Icons.play_arrow_rounded), label: Text(run.loaded > 0 ? bi('Leave now · ${run.loaded} ticket${run.loaded == 1 ? '' : 's'}', 'Salir ahora · ${run.loaded} orden${run.loaded == 1 ? '' : 'es'}') : tr('Leave now')))
            else if (stopsLeft == 0)
              FilledButton.icon(onPressed: busy ? null : onDone, style: FilledButton.styleFrom(backgroundColor: teal, foregroundColor: Colors.white), icon: const Icon(Icons.home_rounded), label: Text(tr('Back at the shop')))
            else
              Text(bi('$stopsLeft stop${stopsLeft == 1 ? '' : 's'} to go', stopsLeft == 1 ? 'Falta 1 parada' : 'Faltan $stopsLeft paradas'), textAlign: TextAlign.center),
          ]),
        ),
      ),
    );
  }
}

class _AskCard extends StatelessWidget {
  const _AskCard({required this.ask, required this.busy, required this.onAnswer});
  final PartsAsk ask;
  final bool busy;
  final void Function(bool take) onAnswer;
  @override
  Widget build(BuildContext context) {
    final left = ask.endsAt?.difference(DateTime.now()).inMinutes;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Card(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18), side: const BorderSide(color: amber, width: 2)),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(tr('PARTS NEEDS A HAND'), style: TextStyle(fontWeight: FontWeight.w800, letterSpacing: 1.2, color: amber)),
            const SizedBox(height: 6),
            Text(ask.shopName, style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w800)),
            Text([ask.address, if (ask.miles != null) bi('${ask.miles} mi from you', 'a ${ask.miles} mi de ti')].where((x) => x.isNotEmpty).join(' · ')),
            Text('${boxesText(ask.boxes)}${(ask.invoice ?? '').isNotEmpty ? ' · ${tr('invoice')} ${ask.invoice}' : ''}${(ask.note ?? '').isNotEmpty ? ' · ${ask.note}' : ''}'),
            if (left != null) Text(left <= 0 ? tr('Going back to the counter now') : bi('Goes back to the counter in $left min', 'Regresa al mostrador en $left min'), style: Theme.of(context).textTheme.bodySmall),
            const SizedBox(height: 12),
            Row(children: [
              Expanded(child: OutlinedButton(onPressed: busy ? null : () => onAnswer(false), child: Text(tr('Not now')))),
              const SizedBox(width: 10),
              Expanded(child: FilledButton(onPressed: busy ? null : () => onAnswer(true), child: Text(tr("I'll take it")))),
            ]),
          ]),
        ),
      ),
    );
  }
}

/// The next stop, big: where, about when, a check list, and Delivered.
class _StopCard extends StatelessWidget {
  const _StopCard({required this.stop, required this.ticked, required this.busy, required this.onTick, required this.onDeliver, required this.onFail});
  final PartsStop stop;
  final Set<int> ticked;
  final bool busy;
  final void Function(int id, bool on) onTick;
  final VoidCallback onDeliver;
  final VoidCallback onFail;
  @override
  Widget build(BuildContext context) {
    final s = stop.shop;
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    return Card(
      clipBehavior: Clip.antiAlias,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Container(
          color: amber.withValues(alpha: .16),
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
          child: Row(children: [
            const Icon(Icons.storefront_rounded, color: amber),
            const SizedBox(width: 8),
            Expanded(child: Text(tr('NEXT STOP'), style: TextStyle(fontWeight: FontWeight.w800, letterSpacing: 1.2))),
            if (stop.eta != null) Text(bi('About ${clock(stop.eta)}', 'Como a las ${clock(stop.eta)}'), style: const TextStyle(fontWeight: FontWeight.w800)),
          ]),
        ),
        Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Wrap(spacing: 6, runSpacing: 6, children: [
              if (stop.hot) Chip(label: Text(tr('Hot shot')), backgroundColor: Colors.red.shade700, labelStyle: const TextStyle(color: Colors.white), visualDensity: VisualDensity.compact),
              if (stop.help) Chip(label: Text(tr('Helping parts')), visualDensity: VisualDensity.compact),
              if ((s.hours ?? '').isNotEmpty) Chip(label: Text(bi('Receiving ${s.hours}', 'Recibe ${s.hours}')), visualDensity: VisualDensity.compact),
            ]),
            Text(s.name, style: t.headlineMedium?.copyWith(fontWeight: FontWeight.w800)),
            if (s.address.isNotEmpty) Text(s.address, style: t.titleMedium),
            if ((s.notes ?? '').isNotEmpty)
              Container(
                margin: const EdgeInsets.only(top: 10),
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(color: scheme.surfaceContainerHighest, borderRadius: BorderRadius.circular(10)),
                child: Text(s.notes!),
              ),
            const SizedBox(height: 12),
            Row(children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: () => launchUrl(directionsUrl(Place(lat: s.lat, lng: s.lng, address: s.address, toBusiness: false)), mode: LaunchMode.externalApplication),
                  icon: const Icon(Icons.navigation_rounded),
                  label: Text(tr('Navigate')),
                ),
              ),
              if ((s.phone ?? '').isNotEmpty) ...[
                const SizedBox(width: 8),
                IconButton.outlined(tooltip: bi('Call ${s.contact ?? 'the shop'}', 'Llamar a ${s.contact ?? 'el taller'}'), onPressed: () => callNumber(s.phone!), icon: const Icon(Icons.call_rounded)),
              ],
            ]),
            const SizedBox(height: 10),
            for (final tk in stop.tickets)
              CheckboxListTile(
                contentPadding: EdgeInsets.zero,
                value: ticked.contains(tk.id),
                onChanged: busy ? null : (v) => onTick(tk.id, v == true),
                title: Text(tk.title, style: const TextStyle(fontWeight: FontWeight.w700)),
                subtitle: (tk.note ?? '').isNotEmpty ? Text(tk.note!) : null,
                secondary: Text(boxesText(tk.boxes), style: const TextStyle(fontWeight: FontWeight.w700)),
                controlAffinity: ListTileControlAffinity.leading,
              ),
            if (stop.cores > 0)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.recycling_rounded, color: amber),
                title: Text(bi('Pick up ${stop.cores} core${stop.cores == 1 ? '' : 's'} to bring back', 'Recoge ${stop.cores} casco${stop.cores == 1 ? '' : 's'} para regresar'), style: const TextStyle(fontWeight: FontWeight.w700)),
              ),
            const SizedBox(height: 10),
            FilledButton.icon(
              onPressed: busy || ticked.isEmpty ? null : onDeliver,
              style: FilledButton.styleFrom(backgroundColor: teal, foregroundColor: Colors.white, minimumSize: const Size.fromHeight(64)),
              icon: const Icon(Icons.photo_camera_rounded),
              label: Text(ticked.length == stop.tickets.length ? tr('Delivered · take photo') : bi('Delivered ${ticked.length} of ${stop.tickets.length}', 'Entregadas ${ticked.length} de ${stop.tickets.length}')),
            ),
            const SizedBox(height: 4),
            TextButton(onPressed: busy ? null : onFail, child: Text(tr("Couldn't deliver"), style: TextStyle(color: scheme.error))),
          ]),
        ),
      ]),
    );
  }
}

class _LaterStop extends StatelessWidget {
  const _LaterStop({required this.stop, required this.number});
  final PartsStop stop;
  final int number;
  @override
  Widget build(BuildContext context) => Card(
        child: ListTile(
          minVerticalPadding: 14,
          leading: CircleAvatar(backgroundColor: amber, foregroundColor: Colors.black, child: Text('$number', style: const TextStyle(fontWeight: FontWeight.w800))),
          title: Text(stop.shop.name, style: const TextStyle(fontWeight: FontWeight.w800)),
          subtitle: Text('${ticketsText(stop.tickets.length)} · ${boxesText(stop.boxes)}${stop.cores > 0 ? bi(' · ${stop.cores} core${stop.cores == 1 ? '' : 's'} back', ' · ${stop.cores} casco${stop.cores == 1 ? '' : 's'} de regreso') : ''}'),
          trailing: stop.eta == null ? null : Text('~${clock(stop.eta)}', style: const TextStyle(fontWeight: FontWeight.w700)),
        ),
      );
}

/// Proof of delivery: photo, who took them, cores picked up, and a signature if the shop needs one.
class DeliverScreen extends StatefulWidget {
  const DeliverScreen({super.key, required this.driver, required this.stop, required this.ticketIds, required this.photoNeeded, this.onSaved});
  final Driver driver;
  final PartsStop stop;
  final List<int> ticketIds;
  final bool photoNeeded;
  final VoidCallback? onSaved;
  @override
  State<DeliverScreen> createState() => _DeliverScreenState();
}

class _DeliverScreenState extends State<DeliverScreen> {
  Uint8List? _photo;
  final _who = TextEditingController();
  final _sig = SignatureController();
  late int _cores = widget.stop.cores;
  String? _error;
  bool _taking = false;

  @override
  void initState() {
    super.initState();
    _who.text = widget.stop.shop.contact ?? '';
    _sig.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _who.dispose();
    _sig.dispose();
    super.dispose();
  }

  Future<void> _snap() async {
    setState(() => _taking = true);
    try {
      final p = await takePartsPhoto();
      if (p != null && mounted) setState(() => _photo = p);
    } catch (_) {
      if (mounted) setState(() => _error = tr('The camera didn’t open. Check the app’s camera permission in your phone’s settings.'));
    } finally {
      if (mounted) setState(() => _taking = false);
    }
  }

  Future<void> _save() async {
    final mode = widget.stop.signature;
    if (widget.photoNeeded && _photo == null) return setState(() => _error = tr('Take a photo of the parts first.'));
    if (_who.text.trim().isEmpty) return setState(() => _error = tr('Who took the parts?'));
    if (mode == 'require' && _sig.isEmpty) return setState(() => _error = tr('This shop needs a signature.'));
    setState(() => _error = null);
    final sig = mode != 'off' && !_sig.isEmpty ? await _sig.png() : null;
    final body = <String, dynamic>{
      'ticket_ids': widget.ticketIds,
      'received_by': _who.text.trim(),
      if (_photo != null) 'photo': 'data:image/jpeg;base64,${base64Encode(_photo!)}',
      if (sig != null) 'signature': 'data:image/png;base64,${base64Encode(sig)}',
      if (widget.stop.cores > 0) 'cores_back': _cores,
    };
    final err = await widget.driver.send(bi('${widget.stop.shop.name}: delivered', '${widget.stop.shop.name}: entregado'), 'POST', '/api/parts/driver/deliver', body, whenSaved: widget.onSaved);
    if (!mounted) return;
    if (err != null && !widget.driver.outbox.items.any((p) => p.path == '/api/parts/driver/deliver')) return setState(() => _error = err);
    Navigator.pop(context, err ?? bi('Delivered to ${widget.stop.shop.name}.${widget.stop.cores > _cores ? ' ${widget.stop.cores - _cores} core${widget.stop.cores - _cores == 1 ? '' : 's'} still owed.' : ''}', 'Entregado en ${widget.stop.shop.name}.${widget.stop.cores > _cores ? ' Faltan ${widget.stop.cores - _cores} casco${widget.stop.cores - _cores == 1 ? '' : 's'}.' : ''}'));
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.stop;
    final t = Theme.of(context).textTheme;
    final mode = s.signature;
    return Scaffold(
      appBar: AppBar(title: Text(s.shop.name, style: const TextStyle(fontWeight: FontWeight.w800))),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        Text(ticketsText(widget.ticketIds.length), style: t.titleMedium),
        const SizedBox(height: 12),
        // Photo
        AspectRatio(
          aspectRatio: 4 / 3,
          child: Material(
            color: Theme.of(context).colorScheme.surfaceContainerHighest,
            borderRadius: BorderRadius.circular(16),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: _taking ? null : _snap,
              child: _photo == null
                  ? Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                      const Icon(Icons.photo_camera_rounded, size: 56),
                      const SizedBox(height: 8),
                      Text(widget.photoNeeded ? tr('Take a photo of the parts') : tr('Take a photo (optional)'), style: t.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
                    ])
                  : Stack(fit: StackFit.expand, children: [
                      Image.memory(_photo!, fit: BoxFit.cover, errorBuilder: (_, _, _) => const Center(child: Icon(Icons.image_rounded, size: 56))),
                      Positioned(right: 10, bottom: 10, child: FilledButton.tonalIcon(style: FilledButton.styleFrom(minimumSize: const Size(0, 48)), onPressed: _snap, icon: const Icon(Icons.refresh_rounded), label: Text(tr('Retake')))),
                    ]),
            ),
          ),
        ),
        const SizedBox(height: 16),
        TextField(controller: _who, textCapitalization: TextCapitalization.words, decoration: InputDecoration(labelText: tr('Who took them?'), prefixIcon: Icon(Icons.person_rounded))),
        if (s.cores > 0) ...[
          const SizedBox(height: 16),
          Text(tr('Cores picked up'), style: t.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
          const SizedBox(height: 6),
          Row(children: [
            IconButton.outlined(iconSize: 28, onPressed: _cores > 0 ? () => setState(() => _cores--) : null, icon: const Icon(Icons.remove_rounded)),
            Expanded(child: Text(bi('$_cores of ${s.cores}', '$_cores de ${s.cores}'), textAlign: TextAlign.center, style: t.headlineSmall?.copyWith(fontWeight: FontWeight.w800))),
            IconButton.outlined(iconSize: 28, onPressed: _cores < s.cores ? () => setState(() => _cores++) : null, icon: const Icon(Icons.add_rounded)),
          ]),
        ],
        if (mode != 'off') ...[
          const SizedBox(height: 16),
          Row(children: [
            Expanded(child: Text(mode == 'require' ? tr('Signature') : tr('Signature (optional)'), style: t.titleMedium?.copyWith(fontWeight: FontWeight.w700))),
            if (!_sig.isEmpty) TextButton(onPressed: _sig.clear, child: Text(tr('Clear'))),
          ]),
          const SizedBox(height: 6),
          SignaturePad(controller: _sig),
        ],
        if (_error != null) Padding(padding: const EdgeInsets.only(top: 12), child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error, fontWeight: FontWeight.w700))),
        const SizedBox(height: 18),
        FilledButton.icon(
          onPressed: widget.driver.busy ? null : _save,
          style: FilledButton.styleFrom(backgroundColor: teal, foregroundColor: Colors.white, minimumSize: const Size.fromHeight(64)),
          icon: const Icon(Icons.check_rounded),
          label: Text(tr('Save delivery')),
        ),
      ]),
    );
  }
}

/// The strokes of a signature, and a picture of them for the shuttle.
class SignatureController extends ChangeNotifier {
  final List<List<Offset>> strokes = [];
  Size size = const Size(600, 200);
  bool get isEmpty => strokes.every((s) => s.length < 2);
  void start(Offset p) {
    strokes.add([p]);
    notifyListeners();
  }

  void add(Offset p) {
    if (strokes.isEmpty) return;
    strokes.last.add(p);
    notifyListeners();
  }

  void clear() {
    strokes.clear();
    notifyListeners();
  }

  /// Dark ink on a clear background, as a PNG.
  Future<Uint8List?> png() async {
    final rec = ui.PictureRecorder();
    final c = Canvas(rec);
    _paint(c, Colors.black);
    final img = await rec.endRecording().toImage(size.width.ceil(), size.height.ceil());
    final data = await img.toByteData(format: ui.ImageByteFormat.png);
    return data?.buffer.asUint8List();
  }

  void _paint(Canvas c, Color ink) {
    final pen = Paint()
      ..color = ink
      ..strokeWidth = 3
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round
      ..style = PaintingStyle.stroke;
    for (final s in strokes) {
      if (s.length < 2) continue;
      final path = Path()..moveTo(s.first.dx, s.first.dy);
      for (final p in s.skip(1)) {
        path.lineTo(p.dx, p.dy);
      }
      c.drawPath(path, pen);
    }
  }
}

class SignaturePad extends StatelessWidget {
  const SignaturePad({super.key, required this.controller});
  final SignatureController controller;
  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    return LayoutBuilder(builder: (context, box) {
      controller.size = Size(box.maxWidth, 180);
      return Container(
        height: 180,
        decoration: BoxDecoration(
          color: dark ? const Color(0xFF0F172A) : Colors.white,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: Theme.of(context).colorScheme.outline),
        ),
        child: GestureDetector(
          onPanStart: (e) => controller.start(e.localPosition),
          onPanUpdate: (e) => controller.add(e.localPosition),
          child: CustomPaint(
            painter: _SigPainter(controller, dark ? Colors.white : Colors.black),
            child: controller.isEmpty ? Center(child: Text(tr('Sign here'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant))) : const SizedBox.expand(),
          ),
        ),
      );
    });
  }
}

class _SigPainter extends CustomPainter {
  _SigPainter(this.c, this.ink) : super(repaint: c);
  final SignatureController c;
  final Color ink;
  @override
  void paint(Canvas canvas, Size size) => c._paint(canvas, ink);
  @override
  bool shouldRepaint(_SigPainter old) => true;
}

/// "No signal" note: the copy kept on the phone, and taps waiting to send.
class OfflineNote extends StatelessWidget {
  const OfflineNote({super.key, required this.driver, this.savedFrom});
  final Driver driver;
  final DateTime? savedFrom;
  @override
  Widget build(BuildContext context) {
    final n = driver.outbox.items.length;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: amber.withValues(alpha: .14), borderRadius: BorderRadius.circular(14), border: Border.all(color: amber.withValues(alpha: .5))),
        child: Row(children: [
          const Icon(Icons.signal_cellular_connected_no_internet_4_bar_rounded, color: amber),
          const SizedBox(width: 10),
          Expanded(
            child: Text([
              if (savedFrom != null) bi('No signal: showing what you had${driver.savedCopyFrom != null ? ' at ${clock(driver.savedCopyFrom)}' : ''}.', 'Sin señal: se muestra lo que tenías${driver.savedCopyFrom != null ? ' a las ${clock(driver.savedCopyFrom)}' : ''}.'),
              if (n > 0) bi('$n tap${n == 1 ? '' : 's'} saved. ${n == 1 ? 'It sends' : 'They send'} by ${n == 1 ? 'itself' : 'themselves'} when you’re back online.', '${n == 1 ? '1 acción guardada. Se envía' : '$n acciones guardadas. Se envían'} solas cuando vuelvas a tener señal.'),
              if (savedFrom == null && n == 0) tr('No signal. Keep going: taps are saved and sent when you’re back online.'),
            ].join(' ')),
          ),
        ]),
      ),
    );
  }
}
