// The Me tab's own cards: your photo, which maps app Navigate opens, and your hours this week.
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import '../i18n.dart';
import 'package:image_picker/image_picker.dart';

import '../driver.dart';
import '../models.dart';
import '../steps.dart';

Widget _card(BuildContext context, String title, String? note, List<Widget> children) {
  final t = Theme.of(context).textTheme;
  return Padding(
    padding: const EdgeInsets.only(top: 12),
    child: Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(18, 16, 18, 14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(title, style: t.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
          if (note != null) ...[const SizedBox(height: 4), Text(note)],
          ...children,
        ]),
      ),
    ),
  );
}

/// Your photo: customers see it with your first name when you're on the way.
class PhotoCard extends StatefulWidget {
  const PhotoCard({super.key, required this.driver});
  final Driver driver;
  @override
  State<PhotoCard> createState() => _PhotoCardState();
}

class _PhotoCardState extends State<PhotoCard> {
  bool _busy = false;
  String? _error;

  Future<void> _pick(ImageSource source) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final f = await ImagePicker().pickImage(source: source, maxWidth: 600, maxHeight: 600, imageQuality: 75, preferredCameraDevice: CameraDevice.front);
      if (f != null) {
        final bytes = await f.readAsBytes();
        if (bytes.length < 3 || bytes[0] != 0xFF || bytes[1] != 0xD8) throw Exception(tr('That kind of picture can’t be used. Try taking a new one with the camera.'));
        await widget.driver.api.setPhoto(bytes);
        await widget.driver.refresh(quiet: true);
      }
    } catch (e) {
      _error = e.toString().replaceFirst('Exception: ', '');
    }
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _remove() async {
    setState(() => _busy = true);
    try {
      await widget.driver.api.removePhoto();
      await widget.driver.refresh(quiet: true);
    } catch (e) {
      _error = e.toString();
    }
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final d = widget.driver;
    final url = d.me!.photoUrl;
    final cs = Theme.of(context).colorScheme;
    return _card(context, tr('Your photo'), url == null ? tr('Add your photo so customers know who to look for.') : tr('Customers see this with your first name.'), [
      const SizedBox(height: 12),
      Row(children: [
        CircleAvatar(
          radius: 34,
          backgroundColor: cs.surfaceContainerHighest,
          foregroundImage: url == null ? null : NetworkImage(d.api.fileUrl(url).toString(), headers: d.api.fileHeaders),
          child: Text(d.me!.firstName.isEmpty ? '?' : d.me!.firstName[0], style: const TextStyle(fontSize: 26, fontWeight: FontWeight.w800)),
        ),
        const SizedBox(width: 14),
        Expanded(
          child: Wrap(spacing: 8, runSpacing: 8, children: [
            FilledButton.tonalIcon(onPressed: _busy ? null : () => _pick(ImageSource.camera), icon: const Icon(Icons.photo_camera_rounded), label: Text(url == null ? tr('Take a photo') : tr('New photo'))),
            OutlinedButton(onPressed: _busy ? null : () => _pick(ImageSource.gallery), child: Text(tr('From your photos'))),
            if (url != null) TextButton(onPressed: _busy ? null : _remove, child: Text(tr('Remove'), style: TextStyle(color: cs.error))),
          ]),
        ),
      ]),
      if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: cs.error))),
    ]);
  }
}

/// English or Spanish for this app (both names shown, so anyone can find it). Kept on this phone.
class LanguageCard extends StatelessWidget {
  const LanguageCard({super.key, required this.driver});
  final Driver driver;
  @override
  Widget build(BuildContext context) {
    return _card(context, 'Language · Idioma', null, [
      const SizedBox(height: 12),
      SegmentedButton<bool>(
        segments: const [ButtonSegment(value: false, label: Text('English')), ButtonSegment(value: true, label: Text('Español'))],
        selected: {Lang.es},
        showSelectedIcon: false,
        onSelectionChanged: (v) => driver.setSpanish(v.first),
      ),
    ]);
  }
}

/// Read stops aloud: off unless the driver turns it on. Kept on this phone.
class VoiceCard extends StatelessWidget {
  const VoiceCard({super.key, required this.driver});
  final Driver driver;
  @override
  Widget build(BuildContext context) {
    final d = driver;
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Card(
        child: Column(children: [
          SwitchListTile(
            contentPadding: const EdgeInsets.fromLTRB(18, 8, 12, 8),
            secondary: const Icon(Icons.record_voice_over_rounded),
            title: Text(tr('Read stops aloud'), style: TextStyle(fontWeight: FontWeight.w800, fontSize: 18)),
            subtitle: Text(tr('The phone says your next stop when it changes, so your eyes stay on the road. Just for you, on this phone.')),
            value: d.readAloud,
            onChanged: (v) => d.setReadAloud(v),
          ),
          if (d.readAloud && d.voice != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(18, 0, 18, 12),
              child: Align(
                alignment: Alignment.centerLeft,
                child: TextButton.icon(onPressed: () => d.voice!.say(tr('Next stop: pick up Riley at 1520 Pearl Street.')), icon: const Icon(Icons.volume_up_rounded), label: Text(tr('Hear a sample'))),
              ),
            ),
          if (d.alerts != null)
            ExpansionTile(
              tilePadding: const EdgeInsets.fromLTRB(18, 0, 12, 0),
              leading: const Icon(Icons.notifications_active_rounded),
              title: Text(tr('Hear each alert'), style: TextStyle(fontWeight: FontWeight.w800)),
              subtitle: Text(tr("Every alert starts with the same heads-up sound, then its own sound, then says what it's about, so you never have to look.")),
              children: [
                for (final k in Driver.alertKinds)
                  ListTile(
                    contentPadding: const EdgeInsets.fromLTRB(18, 0, 12, 0),
                    title: Text(d.alertName(k)),
                    trailing: TextButton.icon(onPressed: () => d.hearAlert(k), icon: const Icon(Icons.play_arrow_rounded), label: Text(tr('Play'))),
                  ),
              ],
            ),
        ]),
      ),
    );
  }
}

/// Which maps app Navigate opens. Kept on this phone.
class NavAppCard extends StatelessWidget {
  const NavAppCard({super.key, required this.driver});
  final Driver driver;
  @override
  Widget build(BuildContext context) {
    // Apple Maps only on iPhones.
    final apps = ['google', 'waze', if (defaultTargetPlatform == TargetPlatform.iOS) 'apple'];
    final now = apps.contains(NavApp.current) ? NavApp.current : 'google';
    return _card(context, tr('Directions'), tr('Navigate opens this maps app.'), [
      const SizedBox(height: 12),
      SegmentedButton<String>(
        segments: [for (final a in apps) ButtonSegment(value: a, label: Text(NavApp.names[a]!))],
        selected: {now},
        showSelectedIcon: false,
        onSelectionChanged: (v) => driver.setNavApp(v.first),
      ),
    ]);
  }
}

/// My hours: this week's shifts from the timesheet (breaks taken out), and earlier weeks.
class HoursCard extends StatefulWidget {
  const HoursCard({super.key, required this.driver});
  final Driver driver;
  @override
  State<HoursCard> createState() => _HoursCardState();
}

class _HoursCardState extends State<HoursCard> {
  MyHours? _h;
  String? _week; // null: this week
  String? _thisMonday;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load([String? week]) async {
    try {
      final h = await widget.driver.api.myHours(week);
      if (mounted) {
        setState(() {
          _h = h;
          _thisMonday ??= week == null ? h.week : null;
          _week = week == null || week == _thisMonday ? null : week;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    }
  }

  static const _dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  // "16:30" → "4:30pm", "08:00–16:00" → "8am–4pm", like the rest of the app.
  static String _t(String? s) {
    final m = RegExp(r'^(\d\d):(\d\d)$').firstMatch(s ?? '');
    if (m == null) return s ?? '';
    final h = int.parse(m[1]!), mm = m[2]!;
    return '${h % 12 == 0 ? 12 : h % 12}${mm == '00' ? '' : ':$mm'}${h < 12 ? 'am' : 'pm'}';
  }
  static String _span(String? s) => (s ?? '').split('–').map(_t).join('–');
  String _dayLabel(String iso, int i) {
    final p = iso.split('-');
    return p.length == 3 ? '${tr(_dayNames[i])} ${int.parse(p[1])}/${int.parse(p[2])}' : tr(_dayNames[i]);
  }

  @override
  Widget build(BuildContext context) {
    final h = _h;
    final t = Theme.of(context).textTheme;
    final thisWeek = _week == null;
    return _card(context, tr('My hours'), null, [
      if (_error != null && h == null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!)),
      if (h == null && _error == null) const Padding(padding: EdgeInsets.all(12), child: Center(child: CircularProgressIndicator())),
      if (h != null) ...[
        Row(children: [
          IconButton(tooltip: tr('Week before'), onPressed: () => _load(h.prev), icon: const Icon(Icons.chevron_left_rounded)),
          Expanded(
            child: Column(children: [
              Text(thisWeek ? tr('This week') : bi('Week of ${_dayLabel(h.week, 0)}', 'Semana del ${_dayLabel(h.week, 0)}'), style: t.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
              Text(hoursText(h.paidMin), style: t.headlineSmall?.copyWith(fontWeight: FontWeight.w800)),
            ]),
          ),
          IconButton(tooltip: tr('Week after'), onPressed: thisWeek ? null : () => _load(h.next == _thisMonday ? null : h.next), icon: const Icon(Icons.chevron_right_rounded)),
        ]),
        const Divider(),
        for (var i = 0; i < h.days.length; i++)
          if (h.days[i].clockIn != null || h.days[i].planned != null)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 5),
              child: Row(children: [
                SizedBox(width: 82, child: Text(_dayLabel(h.days[i].day, i), style: TextStyle(fontWeight: h.days[i].day == h.today ? FontWeight.w800 : FontWeight.w500))),
                Expanded(
                  child: Text(h.days[i].clockIn == null ? bi('Scheduled ${_span(h.days[i].planned)}', 'Programado ${_span(h.days[i].planned)}') : '${_t(h.days[i].clockIn)}–${_t(h.days[i].clockOut)}${h.days[i].breakMin > 0 ? bi(' · ${hoursText(h.days[i].breakMin)} break', ' · ${hoursText(h.days[i].breakMin)} de descanso') : ''}',
                      style: t.bodyMedium),
                ),
                Text(h.days[i].clockIn == null ? '—' : hoursText(h.days[i].paidMin), style: const TextStyle(fontWeight: FontWeight.w700)),
              ]),
            ),
        if (h.days.every((x) => x.clockIn == null && x.planned == null)) Padding(padding: EdgeInsets.symmetric(vertical: 8), child: Text(tr('No shifts this week.'))),
        Padding(padding: const EdgeInsets.only(top: 6), child: Text(tr('Breaks and lunch are taken out. Ask a manager if something looks wrong.'), style: t.bodySmall)),
      ],
    ]);
  }
}
