// The crew side of the app:
// - "Can you drive the shuttle?" A backup call from the front desk (porters and drivers who are off).
// - My shifts: the next two weeks, "Can't make it" (offer the shift to someone), time off requests,
//   and shifts other drivers offered that you can take.
// - Report a problem with a van (damage, an accident, a breakdown) with photos from the camera.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import '../awake.dart';
import '../i18n.dart';
import 'package:image_picker/image_picker.dart';

import '../api.dart';
import '../driver.dart';
import '../models.dart';
import 'theme.dart';

const _amber = Color(0xFFF59E0B);
// Buttons inside a list row (the theme's buttons are full width).
final _compact = ButtonStyle(minimumSize: WidgetStateProperty.all(const Size(0, 40)), padding: WidgetStateProperty.all(const EdgeInsets.symmetric(horizontal: 12)));

String _iso(DateTime d) => '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

void _say(BuildContext context, String text) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));

// ---------- backup call ----------

/// Break / lunch: a button on Today while on shift; while on one, a banner with I'm back.
class BreakCard extends StatelessWidget {
  const BreakCard({super.key, required this.driver});
  final Driver driver;

  String _clock(DateTime t) {
    final h = t.hour % 12 == 0 ? 12 : t.hour % 12;
    return '$h:${t.minute.toString().padLeft(2, '0')} ${t.hour < 12 ? 'AM' : 'PM'}';
  }

  Future<void> _go(BuildContext context, Future<String?> Function() f) async {
    final err = await f();
    if (err != null && context.mounted) _say(context, err);
  }

  @override
  Widget build(BuildContext context) {
    final me = driver.me!;
    final b = me.onBreak;
    final t = Theme.of(context).textTheme;
    if (b != null) {
      final late = b.back != null && b.back!.isBefore(DateTime.now());
      return Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Card(
          color: _amber.withValues(alpha: .14),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 12, 12),
            child: Row(children: [
              Text(b.lunch ? '🥪' : '☕', style: const TextStyle(fontSize: 26)),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(b.kind == 'lunch' ? tr('On lunch') : tr('On break'), style: t.titleMedium?.copyWith(fontWeight: FontWeight.w800)),
                  Text([
                    if (b.at != null) bi('Since ${_clock(b.at!)}', 'Desde las ${_clock(b.at!)}'),
                    if (b.back != null) late ? bi('back was due ${_clock(b.back!)}', 'debías volver a las ${_clock(b.back!)}') : bi('back about ${_clock(b.back!)}', 'regreso como a las ${_clock(b.back!)}'),
                  ].join(' · '), style: TextStyle(color: late ? _amber : null)),
                  Text(tr('No rides are offered to you.')),
                ]),
              ),
              FilledButton(style: _compact, onPressed: driver.busy ? null : () => _go(context, driver.endBreak), child: Text(tr('I’m back'))),
            ]),
          ),
        ),
      );
    }
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Row(children: [
        Expanded(child: OutlinedButton.icon(onPressed: driver.busy ? null : () => _go(context, () => driver.startBreak('break', 15)), icon: const Icon(Icons.coffee_outlined, size: 18), label: Text(tr('Break · 15 min')))),
        const SizedBox(width: 10),
        Expanded(child: OutlinedButton.icon(onPressed: driver.busy ? null : () => _go(context, () => driver.startBreak('lunch', 30)), icon: const Icon(Icons.lunch_dining_outlined, size: 18), label: Text(tr('Lunch · 30 min')))),
      ]),
    );
  }
}

/// Fuel or charge: a button on Me while on shift, and a short form.
class FuelButton extends StatelessWidget {
  const FuelButton({super.key, required this.driver});
  final Driver driver;

  Future<void> _open(BuildContext context) async {
    final amount = TextEditingController();
    final cost = TextEditingController();
    final odo = TextEditingController();
    var kind = 'fuel';
    String? err;
    final saved = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setS) => AlertDialog(
          title: Text(tr('Fuel or charge')),
          content: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              Wrap(spacing: 8, children: [
                ChoiceChip(label: Text(tr('Fuel')), selected: kind == 'fuel', onSelected: (_) => setS(() => kind = 'fuel')),
                ChoiceChip(label: Text(tr('Charge')), selected: kind == 'charge', onSelected: (_) => setS(() => kind = 'charge')),
              ]),
              TextField(controller: amount, keyboardType: const TextInputType.numberWithOptions(decimal: true), decoration: InputDecoration(labelText: kind == 'charge' ? 'kWh' : 'Gallons')),
              TextField(controller: cost, keyboardType: const TextInputType.numberWithOptions(decimal: true), decoration: InputDecoration(labelText: tr('Cost (\$)'))),
              TextField(controller: odo, keyboardType: TextInputType.number, decoration: InputDecoration(labelText: tr('Odometer (optional)'))),
              if (err != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(err!, style: const TextStyle(color: Colors.red))),
            ]),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(tr('Cancel'))),
            FilledButton(
              style: _compact,
              onPressed: () async {
                try {
                  await driver.api.logFuel(kind: kind, amount: double.tryParse(amount.text.trim()), cost: double.tryParse(cost.text.trim()), odometer: int.tryParse(odo.text.trim()));
                  if (ctx.mounted) Navigator.pop(ctx, true);
                } on ApiError catch (e) {
                  setS(() => err = e.message);
                }
              },
              child: Text(tr('Save')),
            ),
          ],
        ),
      ),
    );
    if (saved == true && context.mounted) _say(context, tr('Saved. It’s on the van’s record.'));
  }

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(top: 12),
        child: OutlinedButton.icon(onPressed: () => _open(context), icon: const Icon(Icons.local_gas_station_outlined), label: Text(tr('Log fuel or charge'))),
      );
}

class BackupCallCard extends StatefulWidget {
  const BackupCallCard({super.key, required this.driver});
  final Driver driver;
  @override
  State<BackupCallCard> createState() => _BackupCallCardState();
}

class _BackupCallCardState extends State<BackupCallCard> {
  BackupCall? _call;
  String? _done; // what to show after answering
  Timer? _timer;
  bool _sending = false;

  @override
  void initState() {
    super.initState();
    _load();
    _timer = Timer.periodic(const Duration(seconds: 30), (_) => appAwake.value ? _load() : null);
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final c = await widget.driver.api.backupCall();
      if (mounted && _done == null) setState(() => _call = c);
    } catch (_) {/* an older shuttle, or no signal */}
  }

  Future<void> _answer(bool yes) async {
    final c = _call;
    if (c == null) return;
    setState(() => _sending = true);
    try {
      final (filled, you, by) = await widget.driver.api.answerBackup(c.id, yes);
      if (!mounted) return;
      setState(() {
        _sending = false;
        if (!yes) {
          _call = null;
        } else {
          _done = you ? tr('Thanks! You’re the backup driver. Start a shift when you’re ready.') : filled ? bi('${by ?? 'Someone'} got there first. Thanks anyway!', '${by ?? 'Alguien'} llegó primero. ¡Gracias de todos modos!') : tr('Thanks!');
        }
      });
    } catch (e) {
      if (mounted) {
        setState(() => _sending = false);
        _say(context, e.toString());
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = _call;
    if (c == null || c.answer == 'no') return const SizedBox.shrink();
    final t = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Card(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: const BorderSide(color: _amber, width: 2)),
        color: _amber.withValues(alpha: .12),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(_done != null ? tr('Backup driver') : tr('Can you drive the shuttle?'), style: t.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
            const SizedBox(height: 4),
            Text(_done ?? bi('${c.by ?? 'The front desk'} needs a backup driver${c.note.isNotEmpty ? ': “${c.note}”' : '.'}', '${c.by ?? 'El mostrador'} necesita un conductor de respaldo${c.note.isNotEmpty ? ': “${c.note}”' : '.'}')),
            if (_done == null) ...[
              const SizedBox(height: 12),
              Row(children: [
                Expanded(child: FilledButton(onPressed: _sending ? null : () => _answer(true), child: Text(tr('I can')))),
                const SizedBox(width: 10),
                Expanded(child: OutlinedButton(onPressed: _sending ? null : () => _answer(false), child: Text(tr('Not now')))),
              ]),
            ],
          ]),
        ),
      ),
    );
  }
}

// ---------- my shifts, time off, swaps ----------

class MyShiftsCard extends StatefulWidget {
  const MyShiftsCard({super.key, required this.driver});
  final Driver driver;
  @override
  State<MyShiftsCard> createState() => _MyShiftsCardState();
}

class _MyShiftsCardState extends State<MyShiftsCard> {
  MySchedule? _plan;
  CrewRequests _reqs = CrewRequests();
  bool _hasRequests = false; // an older shuttle has no time off / swaps

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final api = widget.driver.api;
    try {
      final p = await api.mySchedule();
      if (mounted) setState(() => _plan = p);
    } catch (_) {
      return; // an older shuttle, or no signal: no card
    }
    try {
      final r = await api.crewRequests();
      if (mounted) {
        setState(() {
          _reqs = r;
          _hasRequests = true;
        });
      }
    } catch (_) {/* older shuttle */}
  }

  Future<void> _run(Future<void> Function() go, [String? done]) async {
    try {
      await go();
      if (mounted && done != null) _say(context, done);
    } catch (e) {
      if (mounted) _say(context, e.toString());
    }
    await _load();
  }

  String _dayName(String day, String today) {
    if (day == today) return tr('Today');
    final d = DateTime.tryParse(day);
    final t = DateTime.tryParse(today);
    if (d != null && t != null && d.difference(t).inDays == 1) return tr('Tomorrow');
    return ShiftSwap(id: 0, day: day, status: '', fromName: '').dayName;
  }

  Future<void> _cantMakeIt(PlannedShift s, String today) async {
    int? to;
    final note = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) => AlertDialog(
          title: Text(bi('Can’t make ${_dayName(s.day, today).toLowerCase() == 'today' ? 'today' : _dayName(s.day, today)}?', '¿No puedes ${s.day == today ? 'hoy' : 'el ${_dayName(s.day, today)}'}?')),
          content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(bi('${s.hours}. We’ll ask the others if someone can take it. It stays yours until someone does${_reqs.swapsNeedOk ? ' and a manager says OK' : ''}.', '${s.hours}. Les preguntaremos a los demás si alguien lo puede tomar. Sigue siendo tuyo hasta que alguien lo tome${_reqs.swapsNeedOk ? ' y un gerente lo apruebe' : ''}.')),
            const SizedBox(height: 12),
            DropdownButtonFormField<int?>(
              isExpanded: true,
              initialValue: to,
              decoration: InputDecoration(labelText: tr('Ask')),
              items: [
                DropdownMenuItem<int?>(value: null, child: Text(tr('Anyone who’s free'))),
                for (final p in _reqs.people) DropdownMenuItem<int?>(value: p.id, child: Text(p.name)),
              ],
              onChanged: (v) => set(() => to = v),
            ),
            const SizedBox(height: 8),
            TextField(controller: note, maxLength: 200, decoration: InputDecoration(labelText: tr('Note (optional)'))),
          ]),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(tr('Cancel'))),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(tr('Ask'))),
          ],
        ),
      ),
    );
    if (ok == true) await _run(() => widget.driver.api.offerShift(s.day, toId: to, note: note.text), tr('Asked. You’ll get a notification when someone takes it.'));
  }

  Future<void> _timeOff(String today) async {
    final first = DateTime.tryParse(today) ?? DateTime.now();
    final range = await showDateRangePicker(
      context: context,
      firstDate: first,
      lastDate: first.add(const Duration(days: 365)),
      helpText: tr('Days off'),
      saveText: 'Next',
    );
    if (range == null || !mounted) return;
    final note = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(tr('Request time off')),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(TimeOff(id: 0, from: _iso(range.start), to: _iso(range.end), status: '').days, style: const TextStyle(fontWeight: FontWeight.w700)),
          const SizedBox(height: 8),
          TextField(controller: note, maxLength: 200, decoration: InputDecoration(labelText: tr('Note (optional)'), hintText: tr('e.g. Family wedding'))),
          Text(tr('A manager gets a notification. If they approve, any shifts you have those days come off.')),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(tr('Cancel'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(tr('Send request'))),
        ],
      ),
    );
    if (ok == true) await _run(() => widget.driver.api.askTimeOff(_iso(range.start), _iso(range.end), note: note.text), tr('Sent to the managers.'));
  }

  @override
  Widget build(BuildContext context) {
    final p = _plan;
    if (p == null || (p.shifts.isEmpty && !_hasRequests)) return const SizedBox.shrink();
    final t = Theme.of(context).textTheme;
    final api = widget.driver.api;
    final label = t.labelLarge?.copyWith(letterSpacing: 1.1, fontWeight: FontWeight.w800);
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Card(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(18, 12, 12, 10),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              Expanded(child: Text(tr('My shifts'), style: t.titleLarge?.copyWith(fontWeight: FontWeight.w800))),
              if (_hasRequests && _reqs.timeOffOn) TextButton.icon(onPressed: () => _timeOff(p.today), icon: const Icon(Icons.beach_access_outlined, size: 18), label: Text(tr('Time off'))),
            ]),
            if (_reqs.swapsOn && _reqs.openSwaps.isNotEmpty) ...[
              const SizedBox(height: 6),
              Text(tr('UP FOR GRABS'), style: label),
              for (final s in _reqs.openSwaps)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  dense: true,
                  leading: const Icon(Icons.swap_horiz_rounded, color: _amber),
                  title: Text('${s.dayName} · ${s.hours ?? ''}', style: const TextStyle(fontWeight: FontWeight.w700)),
                  subtitle: Text('${s.fromName}${s.toId != null ? tr(' is asking you') : tr(' needs someone')}${s.note.isNotEmpty ? ' · “${s.note}”' : ''}'),
                  trailing: FilledButton.tonal(
                    style: _compact,
                    onPressed: () => _run(() async {
                      final mine = await api.takeShift(s.id);
                      if (mounted) _say(this.context, mine ? tr('It’s yours. It’s on your shifts now.') : tr('Thanks! A manager will confirm it.'));
                    }),
                    child: Text(tr('Take it')),
                  ),
                ),
              const Divider(),
            ],
            if (p.shifts.isEmpty) Padding(padding: EdgeInsets.symmetric(vertical: 8), child: Text(tr('No shifts planned in the next two weeks.'))),
            for (final s in p.shifts)
              Builder(builder: (context) {
                final o = _reqs.offered(s.day);
                return ListTile(
                  contentPadding: EdgeInsets.zero,
                  dense: true,
                  leading: Icon(s.day == p.today ? Icons.today_rounded : Icons.event_outlined, color: s.day == p.today ? teal : null),
                  title: Text(_dayName(s.day, p.today), style: const TextStyle(fontWeight: FontWeight.w700)),
                  subtitle: Text([
                    '${s.hours}${s.vehicleName != null ? ' · ${s.vehicleName}' : ''}',
                    if (s.note != null) s.note!,
                    if (o != null) '↪ ${o.statusText}${o.takerName != null ? ' (${o.takerName})' : ''}',
                  ].join('\n')),
                  isThreeLine: s.note != null || o != null,
                  trailing: !_hasRequests || !_reqs.swapsOn
                      ? null
                      : o != null
                          ? TextButton(style: _compact, onPressed: () => _run(() => api.keepShift(o.id)), child: Text(tr('Keep it')))
                          : TextButton(style: _compact, onPressed: () => _cantMakeIt(s, p.today), child: Text(tr('Can’t make it'))),
                );
              }),
            if (_reqs.timeOff.isNotEmpty) ...[
              const Divider(),
              Text(tr('TIME OFF'), style: label),
              for (final o in _reqs.timeOff)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  dense: true,
                  leading: Icon(o.status == 'approved' ? Icons.check_circle_rounded : o.status == 'declined' ? Icons.cancel_outlined : Icons.hourglass_top_rounded,
                      color: o.status == 'approved' ? teal : null),
                  title: Text(o.days, style: const TextStyle(fontWeight: FontWeight.w700)),
                  subtitle: Text('${o.statusText}${o.answer.isNotEmpty ? ' · “${o.answer}”' : ''}'),
                  trailing: o.status == 'pending' ? TextButton(style: _compact, onPressed: () => _run(() => api.cancelTimeOff(o.id)), child: Text(tr('Take back'))) : null,
                ),
            ],
          ]),
        ),
      ),
    );
  }
}

// ---------- report a problem ----------

/// Takes a photo of the damage (the phone's camera). Tests and the demo swap it for a pretend camera.
Future<Uint8List?> Function() takeProblemPhoto = () async {
  final f = await ImagePicker().pickImage(source: ImageSource.camera, maxWidth: 1600, maxHeight: 1600, imageQuality: 70);
  return f == null ? null : await f.readAsBytes();
};

class ProblemCard extends StatefulWidget {
  const ProblemCard({super.key, required this.driver});
  final Driver driver;
  @override
  State<ProblemCard> createState() => _ProblemCardState();
}

class _ProblemCardState extends State<ProblemCard> {
  List<Incident> _mine = const [];

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final l = await widget.driver.api.myProblems();
      if (mounted) setState(() => _mine = l.where((i) => i.status == 'open' || DateTime.now().difference(i.at).inDays < 7).take(3).toList());
    } catch (_) {/* older shuttle */}
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Card(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(18, 16, 18, 12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(tr('Something wrong with a van?'), style: t.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
            const SizedBox(height: 4),
            Text(tr('Damage, an accident or a breakdown: take photos and tell the managers.')),
            const SizedBox(height: 12),
            FilledButton.icon(
              style: FilledButton.styleFrom(backgroundColor: _amber, foregroundColor: Colors.black),
              onPressed: () async {
                final sent = await Navigator.of(context).push<bool>(MaterialPageRoute(fullscreenDialog: true, builder: (_) => ReportProblemScreen(driver: widget.driver)));
                if (sent == true) {
                  _load();
                  if (context.mounted) _say(context, tr('Sent. The managers have it.'));
                }
              },
              icon: const Icon(Icons.report_problem_outlined),
              label: Text(tr('Report a problem')),
            ),
            for (final i in _mine)
              ListTile(
                contentPadding: EdgeInsets.zero,
                dense: true,
                leading: Icon(i.status == 'fixed' ? Icons.build_circle_outlined : Icons.report_outlined, color: i.status == 'fixed' ? teal : _amber),
                title: Text('${i.kindName}${i.vehicleName != null ? ' · ${i.vehicleName}' : ''}'),
                subtitle: Text(i.status == 'fixed' ? '${tr('Fixed')}${i.fixedNote.isNotEmpty ? ': ${i.fixedNote}' : ''}' : tr('Managers have it')),
              ),
          ]),
        ),
      ),
    );
  }
}

class ReportProblemScreen extends StatefulWidget {
  const ReportProblemScreen({super.key, required this.driver});
  final Driver driver;
  @override
  State<ReportProblemScreen> createState() => _ReportProblemScreenState();
}

class _ReportProblemScreenState extends State<ReportProblemScreen> {
  static const _kinds = {'damage': ('Damage', Icons.car_crash_outlined), 'accident': ('Accident', Icons.warning_amber_rounded), 'breakdown': ('Breakdown', Icons.build_outlined), 'other': ('Other', Icons.help_outline)};
  String _kind = 'damage';
  List<Vehicle> _vans = const [];
  int? _van;
  final _note = TextEditingController();
  final List<Uint8List> _photos = [];
  bool _cantDrive = false;
  // An accident's details for the insurer.
  bool _hurt = false;
  bool _police = false;
  final Map<String, TextEditingController> _d = {
    for (final k in ['injuries_note', 'police_report', 'other_name', 'other_phone', 'other_insurance', 'other_policy', 'other_plate', 'other_vehicle', 'witnesses']) k: TextEditingController(),
  };
  bool _sending = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _van = widget.driver.me?.vehicleId;
    widget.driver.api.vehicles().then((v) {
      if (!mounted) return;
      setState(() {
        _vans = v.where((x) => x.use == null || x.use == 'shuttle').toList();
        if (_van == null && _vans.length == 1) _van = _vans.first.id;
      });
    }, onError: (_) {});
  }

  @override
  void dispose() {
    _note.dispose();
    for (final c in _d.values) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _photo() async {
    if (_photos.length >= 6) return;
    final p = await takeProblemPhoto();
    if (p != null && mounted) setState(() => _photos.add(p));
  }

  Map<String, dynamic> _details() {
    final d = <String, dynamic>{'injuries': _hurt, 'police_called': _police};
    _d.forEach((k, c) {
      if (k == 'injuries_note' && !_hurt) return;
      if (k == 'police_report' && !_police) return;
      if (c.text.trim().isNotEmpty) d[k] = c.text.trim();
    });
    return d;
  }

  Widget _field(String key, String label, {TextInputType? type, String? hint}) => Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: TextField(key: Key('acc_$key'), controller: _d[key], keyboardType: type, maxLength: key == 'witnesses' || key == 'injuries_note' ? 400 : 120, decoration: InputDecoration(labelText: label, hintText: hint, counterText: '')),
      );

  Widget _accident(ColorScheme cs) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Card(
          color: cs.errorContainer,
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(tr('After an accident'), style: TextStyle(fontWeight: FontWeight.w800, color: cs.onErrorContainer)),
              const SizedBox(height: 4),
              for (final (i, step) in [
                'Make sure everyone is safe. If anyone is hurt, call 911 first.',
                'Take photos: both vehicles, plates, the damage and the scene.',
                "Get the other driver's name, phone, insurance and plate.",
                'Ask anyone who saw it for their name and phone.',
                "Stay calm and don't argue about whose fault it was. Your manager handles that.",
              ].indexed)
                Padding(padding: const EdgeInsets.only(top: 2), child: Text('${i + 1}. ${tr(step)}', style: TextStyle(color: cs.onErrorContainer))),
            ]),
          ),
        ),
        SwitchListTile(contentPadding: EdgeInsets.zero, value: _hurt, onChanged: (v) => setState(() => _hurt = v), title: Text(tr('Someone was hurt'))),
        if (_hurt) _field('injuries_note', tr('Who, and how (optional)')),
        SwitchListTile(contentPadding: EdgeInsets.zero, value: _police, onChanged: (v) => setState(() => _police = v), title: Text(tr('Police came or were called'))),
        if (_police) _field('police_report', tr('Police report number (if you have it)')),
        Padding(padding: const EdgeInsets.only(top: 6, bottom: 6), child: Text(tr('The other driver (if there was one)'), style: const TextStyle(fontWeight: FontWeight.w700))),
        _field('other_name', tr('Name')),
        _field('other_phone', tr('Phone'), type: TextInputType.phone),
        _field('other_insurance', tr('Insurance company')),
        _field('other_policy', tr('Policy number')),
        _field('other_plate', tr('Plate')),
        _field('other_vehicle', tr('Vehicle'), hint: tr('e.g. Gray Honda Civic')),
        _field('witnesses', tr('Witnesses (names and phones)')),
        const SizedBox(height: 6),
      ]);

  Future<void> _send() async {
    if (_note.text.trim().isEmpty && _photos.isEmpty) {
      setState(() => _error = tr('Say what happened, or add a photo.'));
      return;
    }
    setState(() {
      _sending = true;
      _error = null;
    });
    final pos = widget.driver.tracker.lastPosition;
    try {
      await widget.driver.api.reportProblem(
        kind: _kind,
        vehicleId: _van,
        note: _note.text.trim().isEmpty ? null : _note.text.trim(),
        photos: [for (final p in _photos) 'data:image/jpeg;base64,${base64Encode(p)}'],
        cantDrive: _cantDrive,
        details: _kind == 'accident' ? _details() : null,
        lat: pos?.latitude,
        lng: pos?.longitude,
      );
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) {
        setState(() {
          _sending = false;
          _error = e.toString();
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Scaffold(
      appBar: AppBar(title: Text(tr('Report a problem'))),
      body: SafeArea(
        child: ListView(padding: const EdgeInsets.all(16), children: [
          Wrap(spacing: 8, runSpacing: 8, children: [
            for (final e in _kinds.entries)
              ChoiceChip(
                showCheckmark: false,
                avatar: Icon(e.value.$2, size: 18),
                label: Text(e.value.$1),
                selected: _kind == e.key,
                onSelected: (_) => setState(() => _kind = e.key),
              ),
          ]),
          const SizedBox(height: 14),
          if (_vans.isNotEmpty)
            DropdownButtonFormField<int?>(
              initialValue: _vans.any((v) => v.id == _van) ? _van : null,
              decoration: InputDecoration(labelText: tr('Which van')),
              items: [for (final v in _vans) DropdownMenuItem<int?>(value: v.id, child: Text(v.name))],
              onChanged: (v) => setState(() => _van = v),
            ),
          const SizedBox(height: 12),
          if (_kind == 'accident') _accident(cs),
          TextField(controller: _note, maxLines: 4, maxLength: 1000, decoration: InputDecoration(labelText: tr('What happened'), hintText: tr('e.g. Scraped the back bumper on a post'))),
          Wrap(spacing: 8, runSpacing: 8, children: [
            for (final p in _photos) ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.memory(p, width: 76, height: 76, fit: BoxFit.cover)),
            if (_photos.length < 6)
              SizedBox(
                width: 76,
                height: 76,
                child: OutlinedButton(
                  key: const Key('addPhoto'),
                  style: OutlinedButton.styleFrom(padding: EdgeInsets.zero, shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10))),
                  onPressed: _photo,
                  child: const Icon(Icons.add_a_photo_outlined),
                ),
              ),
          ]),
          const SizedBox(height: 8),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            value: _cantDrive,
            onChanged: (v) => setState(() => _cantDrive = v),
            title: Text(tr('It can’t be driven')),
            subtitle: Text(tr('Takes it off the road until a manager says it’s fixed')),
          ),
          if (_error != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(_error!, style: TextStyle(color: cs.error))),
          FilledButton(onPressed: _sending ? null : _send, child: Text(_sending ? tr('Sending…') : tr('Send to managers'))),
        ]),
      ),
    );
  }
}
