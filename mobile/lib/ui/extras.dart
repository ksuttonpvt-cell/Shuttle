// Small extras for drivers: today's message to customers (and a snow forecast), lost and found,
// and "My achievements" (their own numbers and badges, just for fun).
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../driver.dart';
import '../i18n.dart';

String _num(num n) {
  final s = n.round().toString();
  final out = StringBuffer();
  for (var i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 == 0) out.write(',');
    out.write(s[i]);
  }
  return out.toString();
}

Widget _card(BuildContext context, String title, List<Widget> children, {Widget? action}) {
  final t = Theme.of(context).textTheme;
  return Padding(
    padding: const EdgeInsets.only(top: 12),
    child: Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(18, 16, 18, 14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            Expanded(child: Text(title, style: t.titleLarge?.copyWith(fontWeight: FontWeight.w800))),
            ?action,
          ]),
          ...children,
        ]),
      ),
    ),
  );
}

// ---------------------------------------------------------------------------------------------
// Today's message: what customers were told (running late, no shuttle) and a snow forecast.
// ---------------------------------------------------------------------------------------------
class TodayNote extends StatefulWidget {
  const TodayNote({super.key, required this.driver});
  final Driver driver;
  @override
  State<TodayNote> createState() => _TodayNoteState();
}

class _TodayNoteState extends State<TodayNote> {
  Map<String, dynamic>? _d;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _load();
    _timer = Timer.periodic(const Duration(minutes: 5), (_) => _load());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final d = await widget.driver.api.get('/api/driver/today-note');
      if (mounted) setState(() => _d = d);
    } catch (_) {
      // Older shuttle, or no signal: show nothing.
    }
  }

  @override
  Widget build(BuildContext context) {
    final d = _d;
    if (d == null) return const SizedBox.shrink();
    final n = d['notice'] is Map ? Map<String, dynamic>.from(d['notice'] as Map) : null;
    final f = d['forecast'] is Map ? Map<String, dynamic>.from(d['forecast'] as Map) : null;
    if (n == null && f == null) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;
    final rows = <Widget>[];
    if (n != null) {
      final kind = '${n['kind']}';
      final note = '${Lang.es && '${n['note_es'] ?? ''}'.isNotEmpty ? n['note_es'] : n['note'] ?? ''}';
      final head = kind == 'late'
          ? bi('⏳ Customers were told the shuttle is running about ${n['minutes']} minutes late', '⏳ Se avisó a los clientes que el shuttle va unos ${n['minutes']} minutos tarde')
          : kind == 'closed'
              ? tr('⛔ Customers were told there’s no shuttle today')
              : tr('📣 Today’s message to customers');
      rows.add(Text(head, style: const TextStyle(fontWeight: FontWeight.w800)));
      if (note.isNotEmpty) rows.add(Padding(padding: const EdgeInsets.only(top: 4), child: Text(note)));
    }
    if (f != null) {
      if (rows.isNotEmpty) rows.add(const SizedBox(height: 8));
      rows.add(Text(f['kind'] == 'ice' ? tr('❄️ Ice is forecast today. Drive safe.') : tr('❄️ Snow is forecast today. Drive safe.'), style: const TextStyle(fontWeight: FontWeight.w700)));
    }
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Card(
        color: n != null && n['kind'] == 'closed' ? scheme.errorContainer : scheme.tertiaryContainer,
        child: Padding(padding: const EdgeInsets.all(14), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: rows)),
      ),
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Lost and found: something left in the van after a ride.
// ---------------------------------------------------------------------------------------------
class LostCard extends StatefulWidget {
  const LostCard({super.key, required this.driver});
  final Driver driver;
  @override
  State<LostCard> createState() => _LostCardState();
}

class _LostCardState extends State<LostCard> {
  List<Map<String, dynamic>>? _items;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final d = await widget.driver.api.get('/api/lost');
      final list = (d['items'] as List? ?? const []).map((e) => Map<String, dynamic>.from(e as Map)).toList();
      if (mounted) setState(() => _items = list);
    } catch (_) {
      if (mounted) setState(() => _items = const []);
    }
  }

  Future<void> _add() async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _LostSheet(driver: widget.driver),
    );
    if (saved == true) {
      await _load();
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(tr('Saved. The desk can see it.'))));
    }
  }

  @override
  Widget build(BuildContext context) {
    final items = _items;
    final t = Theme.of(context).textTheme;
    return _card(context, tr('🧳 Lost and found'), [
      const SizedBox(height: 4),
      Text(tr('Find something in the van after a ride? Add it here and the desk will know.')),
      const SizedBox(height: 10),
      FilledButton.icon(onPressed: _add, icon: const Icon(Icons.add_rounded), label: Text(tr('Something left in the van'))),
      if (items != null && items.isNotEmpty) ...[
        const SizedBox(height: 10),
        Text(tr('Waiting to be picked up'), style: t.titleSmall?.copyWith(fontWeight: FontWeight.w700)),
        for (final it in items)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Text('🧳', style: TextStyle(fontSize: 24)),
            title: Text('${it['what']}'),
            subtitle: Text([
              if (it['ride'] is Map && '${(it['ride'] as Map)['customer'] ?? ''}'.isNotEmpty) bi('From ${(it['ride'] as Map)['customer']}', 'De ${(it['ride'] as Map)['customer']}'),
              if (it['texted'] == true) tr('customer texted'),
            ].join(' · ')),
          ),
      ],
    ]);
  }
}

class _LostSheet extends StatefulWidget {
  const _LostSheet({required this.driver});
  final Driver driver;
  @override
  State<_LostSheet> createState() => _LostSheetState();
}

class _LostSheetState extends State<_LostSheet> {
  final _what = TextEditingController();
  List<Map<String, dynamic>> _rides = const [];
  bool _texting = false;
  int? _ride;
  bool _text = true;
  String? _photo;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _loadRides();
  }

  Future<void> _loadRides() async {
    try {
      final d = await widget.driver.api.get('/api/lost/rides');
      if (!mounted) return;
      setState(() {
        _rides = (d['rides'] as List? ?? const []).map((e) => Map<String, dynamic>.from(e as Map)).toList();
        _texting = d['texting'] == true;
      });
    } catch (_) {
      // No rides to pick from: "Not sure" still works.
    }
  }

  @override
  void dispose() {
    _what.dispose();
    super.dispose();
  }

  Future<void> _pickPhoto() async {
    try {
      final f = await ImagePicker().pickImage(source: ImageSource.camera, maxWidth: 1200, maxHeight: 1200, imageQuality: 70);
      if (f == null) return;
      final bytes = await f.readAsBytes();
      if (bytes.length < 3 || bytes[0] != 0xFF || bytes[1] != 0xD8) throw Exception(tr('That kind of picture can’t be used. Try taking a new one with the camera.'));
      setState(() => _photo = 'data:image/jpeg;base64,${base64Encode(bytes)}');
    } catch (e) {
      setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  Future<void> _save() async {
    final what = _what.text.trim();
    if (what.length < 2) {
      setState(() => _error = tr('Say what it is.'));
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.driver.api.post('/api/lost', {
        'what': what,
        'ride_id': _ride,
        'photo': _photo,
        'text_customer': _ride != null && _texting && _text,
      });
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = e.toString().replaceFirst('Exception: ', '');
        });
      }
    }
  }

  String _time(String? iso) {
    final d = DateTime.tryParse(iso ?? '')?.toLocal();
    if (d == null) return '';
    final h = d.hour % 12 == 0 ? 12 : d.hour % 12;
    return '$h:${d.minute.toString().padLeft(2, '0')}${d.hour < 12 ? 'am' : 'pm'}';
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Padding(
      padding: EdgeInsets.fromLTRB(18, 18, 18, 18 + MediaQuery.of(context).viewInsets.bottom),
      child: SingleChildScrollView(
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
          Text(tr('Something left in the van'), style: t.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
          const SizedBox(height: 12),
          DropdownButtonFormField<int?>(
            initialValue: _ride,
            isExpanded: true,
            decoration: InputDecoration(labelText: tr('Which ride?')),
            items: [
              DropdownMenuItem<int?>(value: null, child: Text(tr('Not sure'))),
              for (final r in _rides) DropdownMenuItem<int?>(value: (r['id'] as num).toInt(), child: Text('${r['customer']} · ${_time('${r['at']}')}', overflow: TextOverflow.ellipsis)),
            ],
            onChanged: (v) => setState(() => _ride = v),
          ),
          const SizedBox(height: 10),
          TextField(controller: _what, maxLength: 120, decoration: InputDecoration(labelText: tr('What is it?'), hintText: tr('A black umbrella'))),
          Row(children: [
            OutlinedButton.icon(onPressed: _busy ? null : _pickPhoto, icon: const Icon(Icons.photo_camera_outlined), label: Text(tr('📷 Add a photo'))),
            const SizedBox(width: 10),
            if (_photo != null) const Icon(Icons.check_circle_rounded, color: Colors.green),
          ]),
          if (_ride != null && _texting)
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              value: _text,
              onChanged: (v) => setState(() => _text = v ?? false),
              title: Text(tr('Text the customer that we have it (in their language)')),
            ),
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
          const SizedBox(height: 12),
          FilledButton(onPressed: _busy ? null : _save, child: Text(tr('Save'))),
          TextButton(onPressed: _busy ? null : () => Navigator.of(context).pop(false), child: Text(tr('Cancel'))),
        ]),
      ),
    );
  }
}

// ---------------------------------------------------------------------------------------------
// My achievements: rides, pick ups, drop offs, miles, people helped, and badges.
// ---------------------------------------------------------------------------------------------
class AchievementsCard extends StatefulWidget {
  const AchievementsCard({super.key, required this.driver});
  final Driver driver;
  @override
  State<AchievementsCard> createState() => _AchievementsCardState();
}

class _AchievementsCardState extends State<AchievementsCard> {
  Map<String, dynamic>? _d;
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final d = await widget.driver.api.get('/api/driver/achievements');
      if (!mounted) return;
      setState(() => _d = d);
      final fresh = (d['badges'] as List? ?? const []).map((e) => Map<String, dynamic>.from(e as Map)).where((b) => b['new'] == true).toList();
      if (fresh.isNotEmpty) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          duration: const Duration(seconds: 5),
          content: Text(fresh.length == 1
              ? bi('🎉 New badge: ${fresh.first['name']} ${fresh.first['emoji']}', '🎉 Nueva insignia: ${tr('${fresh.first['name']}')} ${fresh.first['emoji']}')
              : bi('🎉 ${fresh.length} new badges!', '🎉 ¡${fresh.length} insignias nuevas!')),
        ));
      }
    } catch (_) {
      if (mounted) setState(() => _failed = true);
    }
  }

  static const _what = {'rides': 'rides', 'people': 'people helped', 'miles': 'miles'};

  @override
  Widget build(BuildContext context) {
    if (_failed) return const SizedBox.shrink();
    final d = _d;
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    if (d == null) return _card(context, tr('🏆 My achievements'), [const Padding(padding: EdgeInsets.all(12), child: Center(child: CircularProgressIndicator()))]);
    final s = Map<String, dynamic>.from(d['stats'] as Map);
    final badges = (d['badges'] as List).map((e) => Map<String, dynamic>.from(e as Map)).toList();
    final next = (d['next'] as List? ?? const []).map((e) => Map<String, dynamic>.from(e as Map)).toList();
    final earned = badges.where((b) => b['earned'] == true).length;
    num n(String k) => (s[k] as num?) ?? 0;
    final stats = [
      [n('rides'), tr('rides')], [n('pickups'), tr('pick ups')], [n('dropoffs'), tr('drop offs')],
      [n('miles'), tr('miles')], [n('people'), tr('people helped')], [n('days'), tr('days driving')],
    ];
    return _card(context, tr('🏆 My achievements'), [
      Text(bi('$earned of ${badges.length} badges', '$earned de ${badges.length} insignias'), style: t.bodySmall),
      const SizedBox(height: 10),
      GridView.count(
        crossAxisCount: 3,
        shrinkWrap: true,
        physics: const NeverScrollableScrollPhysics(),
        mainAxisSpacing: 8,
        crossAxisSpacing: 8,
        childAspectRatio: 1.25,
        children: [
          for (final st in stats)
            Container(
              decoration: BoxDecoration(color: scheme.surfaceContainerHighest, borderRadius: BorderRadius.circular(12)),
              padding: const EdgeInsets.all(6),
              child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                FittedBox(child: Text(_num(st[0] as num), style: t.titleLarge?.copyWith(fontWeight: FontWeight.w800))),
                Text(st[1] as String, style: t.bodySmall, textAlign: TextAlign.center, maxLines: 2),
              ]),
            ),
        ],
      ),
      for (final g in next) ...[
        const SizedBox(height: 10),
        Text(bi('Next: ${_num(g['goal'] as num)} ${_what[g['what']]} (${_num(g['have'] as num)})', 'Siguiente: ${_num(g['goal'] as num)} ${tr(_what[g['what']] ?? '')} (${_num(g['have'] as num)})'), style: t.bodyMedium),
        const SizedBox(height: 4),
        ClipRRect(
          borderRadius: BorderRadius.circular(99),
          child: LinearProgressIndicator(minHeight: 8, value: ((g['have'] as num) / (g['goal'] as num)).clamp(0, 1).toDouble()),
        ),
      ],
      const SizedBox(height: 12),
      Wrap(spacing: 8, runSpacing: 8, children: [
        for (final b in badges)
          Tooltip(
            message: tr('${b['how']}'),
            child: Container(
              width: 96,
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: b['earned'] == true ? scheme.primary : scheme.outlineVariant, width: b['new'] == true ? 3 : 1),
              ),
              child: Opacity(
                opacity: b['earned'] == true ? 1 : 0.5,
                child: Column(children: [
                  Text(b['earned'] == true ? '${b['emoji']}' : '🔒', style: const TextStyle(fontSize: 26)),
                  Text(tr('${b['name']}'), textAlign: TextAlign.center, style: t.bodySmall?.copyWith(fontWeight: FontWeight.w700)),
                ]),
              ),
            ),
          ),
      ]),
      const SizedBox(height: 8),
      Text(tr('Only you see these. Hold a badge to see how to earn it.'), style: t.bodySmall),
    ]);
  }
}

// ---------------------------------------------------------------------------------------------
// The team's goal for the week: one shared number, nobody ranked.
// ---------------------------------------------------------------------------------------------
class TeamGoalCard extends StatefulWidget {
  const TeamGoalCard({super.key, required this.driver});
  final Driver driver;
  @override
  State<TeamGoalCard> createState() => _TeamGoalCardState();
}

class _TeamGoalCardState extends State<TeamGoalCard> {
  Map<String, dynamic>? _g;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _load();
    _timer = Timer.periodic(const Duration(minutes: 2), (_) => _load());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final d = await widget.driver.api.get('/api/team-goal');
      if (mounted) setState(() => _g = d['team_goal'] is Map ? Map<String, dynamic>.from(d['team_goal'] as Map) : null);
    } catch (_) {
      // Older shuttle, or no signal: show nothing.
    }
  }

  @override
  Widget build(BuildContext context) {
    final g = _g;
    if (g == null) return const SizedBox.shrink();
    final t = Theme.of(context).textTheme;
    final goal = (g['goal'] as num?) ?? 0;
    final done = (g['done'] as num?) ?? 0;
    if (goal <= 0) return const SizedBox.shrink();
    final left = goal - done < 0 ? 0 : goal - done;
    final daysLeft = (g['days_left'] as num?)?.toInt() ?? 0;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Card(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(18, 14, 18, 14),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              Expanded(child: Text(tr('🎯 Team goal this week'), style: t.titleMedium?.copyWith(fontWeight: FontWeight.w800))),
              Text('${_num(done)} / ${_num(goal)}', style: t.titleMedium?.copyWith(fontWeight: FontWeight.w800)),
            ]),
            const SizedBox(height: 8),
            ClipRRect(borderRadius: BorderRadius.circular(99), child: LinearProgressIndicator(minHeight: 10, value: (done / goal).clamp(0, 1).toDouble())),
            const SizedBox(height: 6),
            Text(
              g['hit'] == true
                  ? tr('🎉 Goal reached! Nice work, team.')
                  : '${bi(left == 1 ? '1 ride to go' : '${_num(left)} rides to go', left == 1 ? 'Falta 1 viaje' : 'Faltan ${_num(left)} viajes')} · ${bi(daysLeft == 1 ? '1 day left' : '$daysLeft days left', daysLeft == 1 ? 'Queda 1 día' : 'Quedan $daysLeft días')}',
              style: t.bodySmall,
            ),
          ]),
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Thank-yous: kind words customers left with their rating.
// ---------------------------------------------------------------------------------------------
class ThanksCard extends StatefulWidget {
  const ThanksCard({super.key, required this.driver});
  final Driver driver;
  @override
  State<ThanksCard> createState() => _ThanksCardState();
}

class _ThanksCardState extends State<ThanksCard> {
  List<Map<String, dynamic>>? _list;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final d = await widget.driver.api.get('/api/driver/thanks');
      if (!mounted) return;
      if (d['on'] != true) return;
      final list = (d['thanks'] as List? ?? const []).map((e) => Map<String, dynamic>.from(e as Map)).toList();
      setState(() => _list = list);
      final fresh = list.where((x) => x['new'] == true).toList();
      if (fresh.isNotEmpty) {
        final who = '${fresh.first['customer'] ?? ''}';
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          duration: const Duration(seconds: 5),
          content: Text(fresh.length == 1
              ? bi('💛 ${who.isEmpty ? 'A customer' : who} said thank you', '💛 ${who.isEmpty ? 'Un cliente' : who} te dio las gracias')
              : bi('💛 ${fresh.length} new thank-yous', '💛 ${fresh.length} agradecimientos nuevos')),
        ));
      }
    } catch (_) {
      // Older shuttle: no card.
    }
  }

  String _day(String? iso) {
    final d = DateTime.tryParse(iso ?? '')?.toLocal();
    return d == null ? '' : '${d.month}/${d.day}';
  }

  @override
  Widget build(BuildContext context) {
    final list = _list;
    if (list == null) return const SizedBox.shrink();
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    return _card(context, tr('💬 Thank-yous'), [
      const SizedBox(height: 6),
      if (list.isEmpty) Text(tr('When a customer leaves kind words with their rating, you’ll see them here.')),
      for (final x in list.take(20))
        Container(
          margin: const EdgeInsets.only(top: 8),
          padding: const EdgeInsets.fromLTRB(12, 6, 8, 6),
          decoration: BoxDecoration(border: Border(left: BorderSide(color: scheme.primary, width: 3))),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('“${x['comment']}”', style: t.bodyLarge),
            Text('${'★' * ((x['stars'] as num?)?.toInt() ?? 5)} · ${x['customer'] ?? ''} · ${_day('${x['at']}')}', style: t.bodySmall),
          ]),
        ),
    ]);
  }
}

// ---------------------------------------------------------------------------------------------
// Notes for this driver: messages from the manager, a note left in this van, a break reminder,
// and a button to leave a note for whoever drives this van next.
// ---------------------------------------------------------------------------------------------
class NotesBox extends StatefulWidget {
  const NotesBox({super.key, required this.driver});
  final Driver driver;
  @override
  State<NotesBox> createState() => _NotesBoxState();
}

class _NotesBoxState extends State<NotesBox> {
  Map<String, dynamic>? _d;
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
    try {
      final d = await widget.driver.api.get('/api/driver/notes');
      if (mounted) setState(() => _d = d);
    } catch (_) {
      // Older shuttle, or no signal: show nothing.
    }
  }

  Future<void> _seen(String path, [Map<String, dynamic> body = const {}]) async {
    try {
      await widget.driver.api.post(path, body);
    } catch (_) {
      // Try again next time.
    }
    await _load();
  }

  Widget _note(BuildContext context, {required Color color, required String head, String? sub, required String body, VoidCallback? onGotIt}) {
    final t = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Card(
        child: Container(
          decoration: BoxDecoration(border: Border(left: BorderSide(color: color, width: 4))),
          padding: const EdgeInsets.fromLTRB(14, 12, 14, 10),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(head, style: t.titleSmall?.copyWith(fontWeight: FontWeight.w800)),
            if (sub != null && sub.isNotEmpty) Text(sub, style: t.bodySmall),
            const SizedBox(height: 6),
            Text(body, style: t.bodyLarge),
            if (onGotIt != null) Align(alignment: Alignment.centerRight, child: FilledButton.tonal(onPressed: onGotIt, child: Text(tr('👍 Got it')))),
          ]),
        ),
      ),
    );
  }

  String _time(String? iso) {
    final d = DateTime.tryParse(iso ?? '')?.toLocal();
    if (d == null) return '';
    final h = d.hour % 12 == 0 ? 12 : d.hour % 12;
    return '$h:${d.minute.toString().padLeft(2, '0')} ${d.hour < 12 ? 'AM' : 'PM'}';
  }

  @override
  Widget build(BuildContext context) {
    final me = widget.driver.me;
    final d = _d;
    final out = <Widget>[];
    final scheme = Theme.of(context).colorScheme;
    if (d != null) {
      for (final raw in (d['messages'] as List? ?? const [])) {
        final m = Map<String, dynamic>.from(raw as Map);
        out.add(_note(context, color: scheme.primary, head: '📣 ${m['by'] ?? ''}', sub: _time('${m['at']}'), body: '${m['body']}',
            onGotIt: () => _seen('/api/driver/notes/${m['id']}/seen')));
      }
      if (d['handoff'] is Map) {
        final h = Map<String, dynamic>.from(d['handoff'] as Map);
        out.add(_note(context, color: Colors.orange.shade700, head: bi('📝 Note in ${h['vehicle']}', '📝 Nota en ${h['vehicle']}'), sub: '${h['by'] ?? ''} · ${_time('${h['at']}')}', body: '${h['note']}',
            onGotIt: () => _seen('/api/driver/handoff/seen', {'vehicle_id': h['vehicle_id']})));
      }
      if (d['break_due'] is Map && me?.onBreak == null) {
        final hrs = (d['break_due'] as Map)['hours'];
        out.add(_note(context, color: Colors.green.shade700, head: tr('☕ Time for a break?'),
            body: bi('You’ve been going for $hrs hours. Tap a break below when you stop, and no new rides will come to you.', 'Llevas $hrs horas. Toca un descanso abajo cuando pares y no te llegarán viajes nuevos.')));
      }
    }
    if (out.isEmpty) return const SizedBox.shrink();
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: out);
  }
}

// At the bottom of Today while on shift: leave a note for whoever drives this van next.
Future<void> leaveVanNote(BuildContext context, Driver driver) async {
  final ctl = TextEditingController();
  final text = await showDialog<String>(
    context: context,
    builder: (c) => AlertDialog(
      title: Text(tr('📝 Note for the next driver')),
      content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(tr('The next person who drives this van sees it when they start. Leave it empty to remove your note.')),
        const SizedBox(height: 10),
        TextField(controller: ctl, maxLength: 300, minLines: 2, maxLines: 4, decoration: InputDecoration(hintText: tr('Low on gas. Car seat in the back.'))),
      ]),
      actions: [
        TextButton(onPressed: () => Navigator.pop(c), child: Text(tr('Cancel'))),
        FilledButton(onPressed: () => Navigator.pop(c, ctl.text), child: Text(tr('Save'))),
      ],
    ),
  );
  if (text == null || !context.mounted) return;
  try {
    await driver.api.post('/api/driver/handoff', {'note': text});
    if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text.trim().isEmpty ? tr('Note removed') : tr('Note saved'))));
  } catch (e) {
    if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
  }
}


class LeaveNoteButton extends StatelessWidget {
  const LeaveNoteButton({super.key, required this.driver});
  final Driver driver;
  @override
  Widget build(BuildContext context) => Align(
        alignment: Alignment.center,
        child: TextButton.icon(onPressed: () => leaveVanNote(context, driver), icon: const Icon(Icons.edit_note), label: Text(tr('Note for the next driver'))),
      );
}
