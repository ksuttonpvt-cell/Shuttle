// Ending a shift: first, anything still with the driver (rides, parts stops); then a summary of
// the shift: time, miles, rides, people, parts stops and cores.
import 'package:flutter/material.dart';
import '../i18n.dart';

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
  // 'end', or 'hand_back' (on-board rides marked done, the rest back in line), or null to stay on shift.
  final choice = await showDialog<String>(
    context: context,
    builder: (c) => AlertDialog(
      title: Text(tr('End your shift?')),
      content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        if (open.isEmpty && partsOut == 0) Text(tr('You’ll stop getting rides, and the van’s location stops being shared.')),
        if (open.isNotEmpty) ...[
          Text(onBoard ? tr('You still have a customer on board. Finish that ride first, or a manager will need to.') : tr('Still with you:'), style: const TextStyle(fontWeight: FontWeight.w700)),
          const SizedBox(height: 6),
          for (final r in open.take(5)) Text('• ${r.customerName} · ${typeLabel[r.type] ?? r.type}, ${(statusLabel[r.status] ?? r.status).toLowerCase()}'),
          if (open.length > 5) Text(bi('• and ${open.length - 5} more', '• y ${open.length - 5} más')),
          const SizedBox(height: 8),
          Text(tr('Hand them back so none are left open: rides with a customer on board are marked done, the rest go back in line for another driver.')),
        ],
        if (partsOut > 0) ...[
          const SizedBox(height: 8),
          Text(bi('$partsOut parts stop${partsOut == 1 ? '' : 's'} still out with you. Bring ${partsOut == 1 ? 'it' : 'them'} back to the counter.', 'Todavía traes ${partsOut == 1 ? '1 parada' : '$partsOut paradas'} de refacciones. Regrésala${partsOut == 1 ? '' : 's'} al mostrador.'), style: const TextStyle(fontWeight: FontWeight.w700)),
        ],
      ]),
      actions: [
        TextButton(onPressed: () => Navigator.pop(c), child: Text(tr('Stay on shift'))),
        if (open.isEmpty)
          FilledButton(style: FilledButton.styleFrom(minimumSize: const Size(0, 48)), onPressed: () => Navigator.pop(c, 'end'), child: Text(tr('End shift')))
        else ...[
          TextButton(onPressed: () => Navigator.pop(c, 'end'), child: Text(tr('End shift'))),
          FilledButton(style: FilledButton.styleFrom(minimumSize: const Size(0, 48)), onPressed: () => Navigator.pop(c, 'hand_back'), child: Text(tr('Hand back and end'))),
        ],
      ],
    ),
  );
  if (choice == null || !context.mounted) return;
  final err = await d.endShift(handBack: choice == 'hand_back');
  if (!context.mounted) return;
  if (err != null) return say(context, err);
  ShiftSummary? after;
  try {
    after = await d.api.shiftSummary();
  } catch (_) {
    if (context.mounted) say(context, tr('Shift ended. Thanks!'));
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
          (Icons.schedule_rounded, _span(s.minutes), s.startedAt == null ? tr('On shift') : '${tr('On shift')} · ${clock(s.startedAt)}–${clock(s.endedAt ?? DateTime.now())}'),
          (Icons.route_rounded, '${s.miles.toStringAsFixed(s.miles < 10 ? 1 : 0)} mi', s.vehicle == null ? tr('Driven') : bi('Driven in ${s.vehicle}', 'Manejadas en ${s.vehicle}')),
          (Icons.speed_rounded, _span(s.movingMin), 'Moving'),
          (Icons.check_circle_rounded, '${s.rides}', bi('Rides done · ${s.pickups} pick up${s.pickups == 1 ? '' : 's'}, ${s.dropoffs} drop off${s.dropoffs == 1 ? '' : 's'}', 'Viajes hechos · ${s.pickups} para recoger, ${s.dropoffs} para dejar')),
          (Icons.groups_rounded, '${s.people}', tr('People carried')),
          if (s.thanks > 0) (Icons.favorite_rounded, '${s.thanks}', bi('Thank-you${s.thanks == 1 ? '' : 's'} from customers', 'Agradecimientos de clientes')),
          if (s.noShows > 0) (Icons.person_off_rounded, '${s.noShows}', bi('No-show${s.noShows == 1 ? '' : 's'}', 'No se presentó')),
          if (s.partsStops != null) (Icons.inventory_2_rounded, '${s.partsStops}', '${tr('Parts stops')} · ${ticketsText(s.partsTickets)}'),
          if (s.partsStops != null && s.coresBack > 0) (Icons.recycling_rounded, '${s.coresBack}', tr('Cores brought back')),
        ];
        return SafeArea(
          child: ListView(shrinkWrap: true, padding: const EdgeInsets.fromLTRB(18, 0, 18, 18), children: [
            Text(bi('Nice work, $firstName', '¡Buen trabajo, $firstName!'), style: t.headlineSmall?.copyWith(fontWeight: FontWeight.w800)),
            const SizedBox(height: 2),
            Text(tr('Here’s your shift.')),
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
                  if (s.open.isNotEmpty) bi('${s.open.length} ride${s.open.length == 1 ? ' is' : 's are'} still in your name: tell the desk.', '${s.open.length == 1 ? 'Todavía tienes 1 viaje' : 'Todavía tienes ${s.open.length} viajes'} a tu nombre: avísale al mostrador.'),
                  if (s.partsOut > 0) bi('${s.partsOut} parts stop${s.partsOut == 1 ? '' : 's'} still out with you.', 'Todavía traes ${s.partsOut == 1 ? '1 parada' : '${s.partsOut} paradas'} de refacciones.'),
                ].join(' ')),
              ),
            ],
            const SizedBox(height: 16),
            FilledButton(onPressed: () => Navigator.pop(c), child: Text(tr('Done'))),
          ]),
        );
      },
    );
