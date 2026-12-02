// Keeping the driver going with a bad signal.
//
// - The last rides (and parts stops) the phone saw are kept on the phone, so the app still shows
//   the driver's run when it opens with no signal.
// - Taps that move a ride along (On my way, I'm here, On board, Complete) and parts deliveries are
//   saved when the shuttle can't be reached, shown as done straight away, and sent in order as
//   soon as the signal is back. If the shuttle then says no (someone else changed the ride),
//   the driver is told and the screen shows the shuttle's version.
import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

/// Somewhere on the phone to keep small things (text).
abstract class LocalStore {
  Future<String?> read(String key);
  Future<void> write(String key, String? value);
}

/// The phone's app storage (not the secure storage: nothing secret goes here).
class PrefsStore implements LocalStore {
  SharedPreferences? _p;
  Future<SharedPreferences> get _prefs async => _p ??= await SharedPreferences.getInstance();
  @override
  Future<String?> read(String key) async {
    try {
      return (await _prefs).getString(key);
    } catch (_) {
      return null;
    }
  }

  @override
  Future<void> write(String key, String? value) async {
    try {
      final p = await _prefs;
      if (value == null) {
        await p.remove(key);
      } else {
        await p.setString(key, value);
      }
    } catch (_) {/* the app still works without it */}
  }
}

/// Kept in memory only (tests and the demo).
class MemoryLocal implements LocalStore {
  final Map<String, String> data = {};
  @override
  Future<String?> read(String key) async => data[key];
  @override
  Future<void> write(String key, String? value) async => value == null ? data.remove(key) : data[key] = value;
}

/// A tap waiting to be sent.
class Pending {
  Pending({required this.id, required this.label, required this.method, required this.path, required this.body, required this.at});
  final String id;
  final String label; // what the driver did, e.g. "Riley: I'm here"
  final String method; // POST | PATCH
  final String path;
  final Map<String, dynamic> body;
  final DateTime at;
  Map<String, dynamic> toJson() => {'id': id, 'label': label, 'method': method, 'path': path, 'body': body, 'at': at.toIso8601String()};
  static Pending fromJson(Map<String, dynamic> j) => Pending(
        id: j['id'].toString(),
        label: j['label'].toString(),
        method: j['method'].toString(),
        path: j['path'].toString(),
        body: (j['body'] as Map).cast<String, dynamic>(),
        at: DateTime.tryParse(j['at'].toString()) ?? DateTime.now(),
      );
}

/// The taps waiting to be sent, in the order they were made. Kept on the phone, so they're sent
/// even if the app was closed in between. One list per signed-in business.
class Outbox {
  Outbox(this.store);
  final LocalStore store;
  final List<Pending> items = [];
  String _key = 'outbox';
  int _n = 0;

  Future<void> load(String business) async {
    _key = 'outbox:$business';
    items.clear();
    final raw = await store.read(_key);
    if (raw == null) return;
    try {
      items.addAll((jsonDecode(raw) as List).map((e) => Pending.fromJson((e as Map).cast<String, dynamic>())));
    } catch (_) {/* a broken list is dropped */}
  }

  Future<void> add(String label, String method, String path, Map<String, dynamic> body) async {
    items.add(Pending(id: '${DateTime.now().microsecondsSinceEpoch}-${_n++}', label: label, method: method, path: path, body: body, at: DateTime.now()));
    await _save();
  }

  Future<void> remove(Pending p) async {
    items.removeWhere((x) => x.id == p.id);
    await _save();
  }

  Future<void> clear() async {
    items.clear();
    await _save();
  }

  Future<void> _save() => store.write(_key, items.isEmpty ? null : jsonEncode(items.map((p) => p.toJson()).toList()));
}
