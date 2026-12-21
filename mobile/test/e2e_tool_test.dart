// The check tool (tool/e2e.dart) runs with plain Dart against a real server, so nothing it
// uses may need Flutter (dart:ui or package:flutter), or `dart run tool/e2e.dart` stops working.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('the e2e check tool only uses code that runs without Flutter', () {
    final seen = <String>{};
    final bad = <String>[];
    void walk(String path) {
      if (!seen.add(path)) return;
      final dir = File(path).parent.path;
      for (final m in RegExp(r"^(?:import|export)\s+'([^']+)'", multiLine: true).allMatches(File(path).readAsStringSync())) {
        final uri = m.group(1)!;
        if (uri == 'dart:ui' || uri.startsWith('package:flutter/')) {
          bad.add('$path imports $uri');
        } else if (uri.startsWith('package:turas_driver/')) {
          walk('lib/${uri.substring('package:turas_driver/'.length)}');
        } else if (!uri.contains(':')) {
          walk('$dir/$uri');
        }
      }
    }

    walk('tool/e2e.dart');
    expect(seen.length, greaterThan(3), reason: 'follows the app code the tool uses');
    expect(bad, isEmpty);
  });
}
