import 'dart:async';

import 'package:flutter/material.dart';

import '../driver.dart';
import '../i18n.dart';
import '../models.dart';
import '../steps.dart';
import 'theme.dart';

/// The line at the top of Today: who else is on shift, how busy they are, and how many rides
/// are waiting for a driver. So drivers can see who's free without calling the desk.
class TeamLine extends StatefulWidget {
  const TeamLine({super.key, required this.driver});
  final Driver driver;
  @override
  State<TeamLine> createState() => _TeamLineState();
}

class _TeamLineState extends State<TeamLine> {
  List<Teammate> _team = const [];
  int _waiting = 0;
  DateTime? _seen; // the driver's last refresh we loaded for
  DateTime _at = DateTime(2000);
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _load();
    _timer = Timer.periodic(const Duration(minutes: 1), (_) => _load());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    _seen = widget.driver.lastUpdate;
    _at = DateTime.now();
    try {
      final (team, waiting) = await widget.driver.api.teamLine();
      if (mounted) {
        setState(() {
          _team = team;
          _waiting = waiting;
        });
      }
    } catch (_) {/* an older shuttle, or no signal: keep what we have */}
  }

  String _one(Teammate t) {
    if (t.onBreak) return bi('${t.name}: on break', '${t.name}: en descanso');
    if (t.rides == 0) return bi('${t.name}: free now', '${t.name}: libre ahora');
    final free = t.freeAt == null ? '' : bi(', free about ${clock(t.freeAt)}', ', libre como a las ${clock(t.freeAt)}');
    return bi('${t.name}: ${t.rides} ride${t.rides == 1 ? '' : 's'}$free', '${t.name}: ${t.rides} viaje${t.rides == 1 ? '' : 's'}$free');
  }

  @override
  Widget build(BuildContext context) {
    // A fresh refresh (live update or pull-down) brings a fresh line, at most every 15 seconds.
    if (widget.driver.lastUpdate != _seen && DateTime.now().difference(_at).inSeconds >= 15) Future.microtask(_load);
    final parts = [for (final t in _team) _one(t), if (_waiting > 0) bi('$_waiting waiting for a driver', '$_waiting esperando conductor')];
    if (parts.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(color: Theme.of(context).colorScheme.surfaceContainerHighest, borderRadius: BorderRadius.circular(12)),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(Icons.groups_rounded, size: 20, color: _waiting > 0 ? Colors.amber.shade700 : teal),
          const SizedBox(width: 10),
          Expanded(child: Text(parts.join(' · '), style: Theme.of(context).textTheme.bodyMedium)),
        ]),
      ),
    );
  }
}

/// On shift with loop routes set up: pick the loop you're driving. Riders at its stops see
/// your van on the loop's public map.
class LoopCard extends StatefulWidget {
  const LoopCard({super.key, required this.driver});
  final Driver driver;
  @override
  State<LoopCard> createState() => _LoopCardState();
}

class _LoopCardState extends State<LoopCard> {
  List<LoopRoute>? _loops;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    List<LoopRoute> loops;
    try {
      loops = await widget.driver.api.loops();
    } catch (_) {
      loops = const []; // an older shuttle, or no signal
    }
    if (mounted) setState(() => _loops = loops);
  }

  Future<void> _pick(int? id) async {
    final m = ScaffoldMessenger.of(context);
    setState(() => _saving = true);
    try {
      await widget.driver.api.setLoop(id);
      await widget.driver.refresh(quiet: true);
      m.showSnackBar(SnackBar(content: Text(id == null ? tr('Off the loop.') : tr('You’re on the loop.'))));
    } catch (e) {
      m.showSnackBar(SnackBar(content: Text(e.toString())));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final loops = _loops;
    if (loops == null || loops.isEmpty) return const SizedBox.shrink();
    final mine = widget.driver.me?.loopId;
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(18, 14, 18, 14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            const Icon(Icons.loop_rounded, color: teal),
            const SizedBox(width: 10),
            Expanded(child: Text(tr('Loop route'), style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w800))),
            if (_saving) const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
          ]),
          const SizedBox(height: 4),
          Text(tr('Riders at the stops see your van and when it gets to them.'), style: Theme.of(context).textTheme.bodySmall),
          const SizedBox(height: 10),
          DropdownButtonFormField<int?>(
            initialValue: loops.any((l) => l.id == mine) ? mine : null,
            isExpanded: true,
            decoration: InputDecoration(labelText: tr('Loop route')),
            items: [
              DropdownMenuItem<int?>(value: null, child: Text(tr('Not on a loop'))),
              for (final l in loops) DropdownMenuItem<int?>(value: l.id, child: Text(bi('${l.name} · ${l.stops} stops', '${l.name} · ${l.stops} paradas'), overflow: TextOverflow.ellipsis)),
            ],
            onChanged: _saving ? null : _pick,
          ),
        ]),
      ),
    );
  }
}
