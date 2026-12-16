// Whether the app is in front of the person (false: another app in front, or the screen off).
// Screens with their own timers (the team map, parts, the ride clock) check it so they rest
// in the background instead of waking the phone.
import 'package:flutter/foundation.dart';

final ValueNotifier<bool> appAwake = ValueNotifier<bool>(true);
