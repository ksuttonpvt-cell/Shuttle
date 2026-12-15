import 'package:flutter/material.dart';
import '../i18n.dart';
import 'package:url_launcher/url_launcher.dart';
import '../driver.dart';
import '../models.dart';

/// Your tip apps (Me tab): customers see them after their ride, and tips go straight to you.
class TipCard extends StatefulWidget {
  const TipCard({super.key, required this.driver});
  final Driver driver;
  @override
  State<TipCard> createState() => _TipCardState();
}

class _TipCardState extends State<TipCard> {
  static const most = 3;
  final _handle = TextEditingController();
  String? _app;
  String? _error;
  bool _busy = false;
  List<TipLink>? _tips; // what the shuttle said after the last change (until the next refresh catches up)

  @override
  void dispose() {
    _handle.dispose();
    super.dispose();
  }

  Future<void> _run(Future<List<TipLink>> Function() action, {bool clear = false}) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      _tips = await action();
      if (clear) {
        _handle.clear();
        _app = null;
      }
      // The rest of the app catches up in the background; then the driver's own copy is used again.
      widget.driver.refresh(quiet: true).then((_) {
        if (mounted) setState(() => _tips = null);
      }).ignore();
    } catch (e) {
      _error = e.toString();
    }
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    if (!widget.driver.me!.tipsAllowed) {
      return Padding(
        padding: const EdgeInsets.only(top: 12),
        child: Card(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(18, 16, 18, 16),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text(tr('Your tip links'), style: t.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
              const SizedBox(height: 4),
              Text(tr('A manager has turned off tips for you, so customers don’t see a tip option after your rides.')),
            ]),
          ),
        ),
      );
    }
    final tips = _tips ?? widget.driver.me!.tips;
    final left = tipApps.where((a) => !tips.any((x) => x.service == a.$1)).toList();
    final app = left.any((a) => a.$1 == _app) ? _app! : (left.isEmpty ? null : left.first.$1);
    final hint = left.where((a) => a.$1 == app).map((a) => a.$3).firstOrNull ?? '';
    final shown = app == 'zelle' || app == 'applecash';
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Card(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(18, 16, 18, 14),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(tr('Your tip links'), style: t.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
            const SizedBox(height: 4),
            Text(tr('Customers see these after their ride. Tips go straight to you, not the business. Add up to 3.')),
            for (final x in tips)
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(x.serviceName, style: const TextStyle(fontWeight: FontWeight.w700)),
                subtitle: Text(x.show),
                trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                  if (x.url != null)
                    TextButton(onPressed: () => launchUrl(Uri.parse(x.url!), mode: LaunchMode.externalApplication), child: Text(tr('Test it'))),
                  TextButton(
                    onPressed: _busy ? null : () => _run(() => widget.driver.api.removeTip(x.service)),
                    child: Text(tr('Remove'), style: TextStyle(color: Theme.of(context).colorScheme.error)),
                  ),
                ]),
              ),
            if (tips.length < most && app != null) ...[
              const SizedBox(height: 10),
              DropdownButtonFormField<String>(
                key: ValueKey('tipapp-$app-${tips.length}'),
                initialValue: app,
                decoration: InputDecoration(labelText: tr('Tip app')),
                items: [for (final a in left) DropdownMenuItem(value: a.$1, child: Text(a.$2))],
                onChanged: (v) => setState(() => _app = v),
              ),
              const SizedBox(height: 8),
              TextField(
                controller: _handle,
                autocorrect: false,
                enableSuggestions: false,
                textCapitalization: TextCapitalization.none,
                decoration: InputDecoration(labelText: tr('Your name on it'), hintText: hint, helperText: shown ? tr('Customers will see this email or phone number so they can send to it.') : null, helperMaxLines: 2),
                onSubmitted: (_) => _run(() => widget.driver.api.addTip(app, _handle.text), clear: true),
              ),
              const SizedBox(height: 8),
              OutlinedButton.icon(
                onPressed: _busy ? null : () => _run(() => widget.driver.api.addTip(app, _handle.text), clear: true),
                icon: const Icon(Icons.add_rounded),
                label: Text(tr('Add')),
              ),
            ],
            if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
          ]),
        ),
      ),
    );
  }
}
