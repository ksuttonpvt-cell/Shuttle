// Before a shift: the manager's pre-shift checklist (OK / Problem for each, odometer, a note).
import 'package:flutter/material.dart';
import '../i18n.dart';

import '../driver.dart';
import '../models.dart';
import 'theme.dart';

/// Runs the checklist for a van if the manager turned it on and it isn't done today.
/// True: go ahead and start the shift. False: the driver backed out.
/// An older shuttle (no checklist) or no signal just carries on.
Future<bool> preShiftCheck(BuildContext context, Driver d, Vehicle van) async {
  Checklist c;
  try {
    c = await d.api.checklist(van.id);
  } catch (_) {
    return true;
  }
  if (!c.on || c.doneToday || c.items.isEmpty) return true;
  if (!context.mounted) return false;
  final ok = await Navigator.of(context).push<bool>(MaterialPageRoute(fullscreenDialog: true, builder: (_) => ChecklistScreen(driver: d, van: van, list: c)));
  return ok == true;
}

class ChecklistScreen extends StatefulWidget {
  const ChecklistScreen({super.key, required this.driver, required this.van, required this.list});
  final Driver driver;
  final Vehicle van;
  final Checklist list;
  @override
  State<ChecklistScreen> createState() => _ChecklistScreenState();
}

class _ChecklistScreenState extends State<ChecklistScreen> {
  late final Map<String, bool> _ok = {for (final i in widget.list.items) i: true};
  final _odo = TextEditingController();
  final _note = TextEditingController();
  bool _sending = false;
  String? _error;

  @override
  void dispose() {
    _odo.dispose();
    _note.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      await widget.driver.api.sendChecklist(widget.van.id, _ok, note: _note.text, odometer: int.tryParse(_odo.text.replaceAll(RegExp(r'[^0-9]'), '')));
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
    final t = Theme.of(context).textTheme;
    final cs = Theme.of(context).colorScheme;
    final problems = _ok.values.where((v) => !v).length;
    return Scaffold(
      appBar: AppBar(title: Text(bi('Check ${widget.van.name}', 'Revisar ${widget.van.name}'))),
      body: SafeArea(
        child: ListView(padding: const EdgeInsets.all(16), children: [
          Text(tr('Before you head out. Anything marked “Problem” goes to the managers.'), style: t.bodyMedium),
          const SizedBox(height: 12),
          for (final item in widget.list.items)
            Card(
              child: Padding(
                padding: EdgeInsets.fromLTRB(16, 10, 10, 10),
                child: Row(children: [
                  Expanded(child: Text(item, style: t.titleMedium)),
                  SegmentedButton<bool>(
                    showSelectedIcon: false,
                    segments: [
                      ButtonSegment(value: true, label: Text(tr('OK'))),
                      ButtonSegment(value: false, label: Text(tr('Problem'))),
                    ],
                    selected: {_ok[item]!},
                    style: ButtonStyle(
                      backgroundColor: WidgetStateProperty.resolveWith((s) => !s.contains(WidgetState.selected)
                          ? null
                          : _ok[item]!
                              ? teal.withValues(alpha: .18)
                              : cs.errorContainer),
                    ),
                    onSelectionChanged: (v) => setState(() => _ok[item] = v.first),
                  ),
                ]),
              ),
            ),
          const SizedBox(height: 8),
          TextField(controller: _odo, keyboardType: TextInputType.number, decoration: InputDecoration(labelText: tr('Odometer (optional)'))),
          const SizedBox(height: 10),
          TextField(controller: _note, maxLength: 500, decoration: InputDecoration(labelText: tr('Note (optional)'), hintText: tr('e.g. Low tire on the back left'))),
          if (_error != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(_error!, style: TextStyle(color: cs.error))),
          FilledButton(
            onPressed: _sending ? null : _send,
            child: Text(problems == 0 ? tr('Looks good, start shift') : tr('Send and start shift')),
          ),
        ]),
      ),
    );
  }
}
