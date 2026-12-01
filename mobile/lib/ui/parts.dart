import 'dart:async';

import 'package:flutter/material.dart';

import '../driver.dart';
import 'desk.dart';

/// Parts runs: a banner on Today when there's a parts run to drive, stops out with this driver,
/// or the parts counter asking for a hand. It opens the parts page, signed in, inside the app.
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
    _timer = Timer.periodic(const Duration(seconds: 20), (_) => _load());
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
      // Not this business, or no connection: no banner.
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = _s;
    if (s == null || (s.stops == 0 && s.runs == 0 && s.asks == 0)) return const SizedBox.shrink();
    final asks = s.asks > 0;
    final title = asks ? 'Parts needs a hand' : 'Parts run';
    final sub = asks ? 'A part to drop on your way' : s.stops > 0 ? '${s.stops} stop${s.stops == 1 ? '' : 's'} to deliver' : 'You have a run today';
    const amber = Color(0xFFF59E0B);
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Card(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: const BorderSide(color: amber, width: 2)),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 12, 12),
          child: Row(children: [
            const Icon(Icons.inventory_2_rounded, color: amber, size: 30),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(title, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
                Text(sub),
              ]),
            ),
            const SizedBox(width: 8),
            FilledButton(
              style: FilledButton.styleFrom(minimumSize: const Size(88, 44)),
              onPressed: () async {
                final dark = Theme.of(context).brightness == Brightness.dark ? 'dark' : 'light';
                await openFullSite(context, widget.driver, '/driver/parts?app=1&theme=$dark');
                _load();
              },
              child: Text(asks ? 'See it' : 'Open'),
            ),
          ]),
        ),
      ),
    );
  }
}
