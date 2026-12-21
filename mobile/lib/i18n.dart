// The driver app in English or Spanish. Each driver picks on the Me tab (it starts in the
// phone's own language). Spanish words live in es.dart, keyed by the English text, so they're
// easy to read and fix in one place; anything missing shows in English.
import 'es.dart';

class Lang {
  /// true: Spanish. Set at start from the phone (main.dart; or the driver's choice) and on the Me tab.
  /// (No Flutter here, so the check tool in tool/e2e.dart can run with plain Dart.)
  static bool es = false;
}

/// A fixed piece of text: Spanish from es.dart when the driver uses Spanish.
String tr(String en) => Lang.es ? (esText[en] ?? en) : en;

/// Text with names, times or numbers in it: both languages written out side by side.
String bi(String en, String es) => Lang.es ? es : en;

/// The business's kind of place in Spanish, with its article: "el concesionario", "la oficina".
String placeEs(String place) {
  const words = {
    'dealership': 'el concesionario', 'hotel': 'el hotel', 'shop': 'el taller', 'body shop': 'el taller', 'lot': 'el estacionamiento',
    'office': 'la oficina', 'clinic': 'la clínica', 'center': 'el centro', 'base': 'la base', 'store': 'la tienda', 'airport': 'el aeropuerto',
  };
  return words[place.toLowerCase()] ?? 'el lugar';
}

/// "al concesionario", "a la oficina" (to the place).
String toPlaceEs(String place) {
  final p = placeEs(place);
  return p.startsWith('el ') ? 'al ${p.substring(3)}' : 'a $p';
}

/// "del concesionario", "de la oficina" (from the place).
String fromPlaceEs(String place) {
  final p = placeEs(place);
  return p.startsWith('el ') ? 'del ${p.substring(3)}' : 'de $p';
}

/// "1 ride", "3 rides" / "1 viaje", "3 viajes"
String ridesText(int n) => bi('$n ride${n == 1 ? '' : 's'}', '$n viaje${n == 1 ? '' : 's'}');

/// "2 boxes" / "2 cajas", "1 ticket" / "1 orden"
String boxesText(int n) => bi('$n box${n == 1 ? '' : 'es'}', '$n caja${n == 1 ? '' : 's'}');
String ticketsText(int n) => bi('$n ticket${n == 1 ? '' : 's'}', '$n orden${n == 1 ? '' : 'es'}');

/// "1 passenger", "2 passengers" / "1 pasajero", "2 pasajeros"
String passengersText(int n) => bi('$n passenger${n == 1 ? '' : 's'}', '$n pasajero${n == 1 ? '' : 's'}');
