// Ending a shift: first, anything still with the driver (rides, parts stops); then a summary of
// the shift: time, miles, rides, people, parts stops and cores.
import 'package:flutter/material.dart';

import '../driver.dart';
import '../models.dart';
import '../steps.dart';
import 'ride.dart';
import 'theme.dart';

Future<void> endShiftFlow(BuildContext context, Driver d) async {
  final me = d.me!;
  ShiftSummary? before;
  try {
    before = await d.api.shiftSummary();
  } catch (_) {/* the check is a nicety: ending still works */}
  if (!context.mounted) return;
  final open = before?.open ?? d.rides.mine(me.id);
  final onBoard = open.any((r) => r.status == 'onboard');
  final partsOut = before?.partsOut ?? 0;
  final ok = await showDialog<bool>(
    context: context,
    builder: (c) => AlertDialog(
      title: const Text('End your shift?'),
      content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        if (open.isEmpty && partsOut == 0) const Text('You’ll stop getting rides, and the van’s location stops being shared.'),
        if (open.isNotEmpty) ...[
          Text(onBoard ? 'You still have a customer on board. Finish that ride first, or a manager will need to.' : 'Still with you:', style: const TextStyle(fontWeight: FontWeight.w700)),
          const SizedBox(height: 6),
          for (final r in open.take(5)) Text('• ${r.customerName} · ${typeLabel[r.type] ?? r.type}, ${(statusLabel[r.status] ?? r.status).toLowerCase()}'),
          if (open.length > 5) Text('• and ${open.length - 5} more'),
          const SizedBox(height: 8),
          const Text('Give them back on the Rides tab (or tell the desk) so someone else can take them.'),
        ],
        if (partsOut > 0) ...[
          const SizedBox(height: 8),
          Text('$partsOut parts stop${partsOut == 1 ? '' : 's'} still out with you. Bring ${partsOut == 1 ? 'it' : 'them'} back to the counter.', style: const TextStyle(fontWeight: FontWeight.w700)),
        ],
      ]),
      actions: [
        TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Stay on shift')),
        FilledButton(style: FilledButton.styleFrom(minimumSize: const Size(0, 48)), onPressed: () => Navigator.pop(c, true), child: const Text('End shift')),
      ],
    ),
  );
  if (ok != true || !context.mounted) return;
  final err = await d.endShift();
  if (!context.mounted) return;
  if (err != null) return say(context, err);
  ShiftSummary? after;
  try {
    after = await d.api.shiftSummary();
  } catch (_) {
    if (context.mounted) say(context, 'Shift ended. Thanks!');
    return;
  }
  if (context.mounted) await showShiftSummary(context, me.firstName, after);
}

String _span(int minutes) => minutes < 60 ? '$minutes min' : '${minutes ~/ 60} h ${(minutes % 60).toString().padLeft(2, '0')} min';

Future<void> showShiftSummary(BuildContext context, String firstName, ShiftSummary s) => showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (c) {
        final t = Theme.of(c).textTheme;
        final tiles = <(IconData, String, String)>[
          (Icons.schedule_rounded, _span(s.minutes), s.startedAt == null ? 'On shift' : 'On shift · ${clock(s.startedAt)}–${clock(s.endedAt ?? DateTime.now())}'),
          (Icons.route_rounded, '${s.miles.toStringAsFixed(s.miles < 10 ? 1 : 0)} mi', s.vehicle == null ? 'Driven' : 'Driven in ${s.vehicle}'),
          (Icons.speed_rounded, _span(s.movingMin), 'Moving'),
          (Icons.check_circle_rounded, '${s.rides}', 'Rides done · ${s.pickups} pick up${s.pickups == 1 ? '' : 's'}, ${s.dropoffs} drop off${s.dropoffs == 1 ? '' : 's'}'),
          (Icons.groups_rounded, '${s.people}', 'People carried'),
          if (s.noShows > 0) (Icons.person_off_rounded, '${s.noShows}', 'No-show${s.noShows == 1 ? '' : 's'}'),
          if (s.partsStops != null) (Icons.inventory_2_rounded, '${s.partsStops}', 'Parts stops · ${s.partsTickets} ticket${s.partsTickets == 1 ? '' : 's'}'),
          if (s.partsStops != null && s.coresBack > 0) (Icons.recycling_rounded, '${s.coresBack}', 'Cores brought back'),
        ];
        return SafeArea(
          child: ListView(shrinkWrap: true, padding: const EdgeInsets.fromLTRB(18, 0, 18, 18), children: [
            Text('Nice work, $firstName', style: t.headlineSmall?.copyWith(fontWeight: FontWeight.w800)),
            const SizedBox(height: 2),
            const Text('Here’s your shift.'),
            const SizedBox(height: 14),
            GridView.count(
              crossAxisCount: 2,
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              mainAxisSpacing: 10,
              crossAxisSpacing: 10,
              childAspectRatio: 1.2,
              children: [
                for (final (icon, big, label) in tiles)
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                        Icon(icon, color: teal),
                        Text(big, style: t.headlineSmall?.copyWith(fontWeight: FontWeight.w800)),
                        Text(label, style: t.bodySmall, maxLines: 2, overflow: TextOverflow.ellipsis),
                      ]),
                    ),
                  ),
              ],
            ),
            if (s.open.isNotEmpty || s.partsOut > 0) ...[
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(color: Colors.amber.withValues(alpha: .15), borderRadius: BorderRadius.circular(12)),
                child: Text([
                  if (s.open.isNotEmpty) '${s.open.length} ride${s.open.length == 1 ? ' is' : 's are'} still in your name: tell the desk.',
                  if (s.partsOut > 0) '${s.partsOut} parts stop${s.partsOut == 1 ? '' : 's'} still out with you.',
                ].join(' ')),
              ),
            ],
            const SizedBox(height: 16),
            FilledButton(onPressed: () => Navigator.pop(c), child: const Text('Done')),
          ]),
        );
      },
    );
