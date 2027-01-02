// Read stops aloud: the phone's own text-to-speech says the next stop (only when the driver
// turns it on, on the Me tab). It lowers other audio (music, the maps app) while it speaks.
import 'package:flutter/foundation.dart';
import 'package:flutter_tts/flutter_tts.dart';

import 'driver.dart';
import 'i18n.dart';

class PhoneVoice implements Voice {
  final FlutterTts _tts = FlutterTts();
  bool _ready = false;

  Future<void> _init() async {
    if (_ready) return;
    _ready = true;
    await _tts.setSpeechRate(kIsWeb ? 1.0 : 0.5);
    await _tts.awaitSpeakCompletion(true); // say() waits until it's said (the ride-offer alarm needs that)
    if (!kIsWeb && defaultTargetPlatform == TargetPlatform.iOS) {
      await _tts.setSharedInstance(true);
      await _tts.setIosAudioCategory(IosTextToSpeechAudioCategory.playback,
          [IosTextToSpeechAudioCategoryOptions.duckOthers, IosTextToSpeechAudioCategoryOptions.mixWithOthers], IosTextToSpeechAudioMode.voicePrompt);
    }
  }

  @override
  Future<void> say(String text) async {
    try {
      await _init();
      await _tts.setLanguage(Lang.es ? 'es-US' : 'en-US');
      await _tts.stop();
      await _tts.speak(text);
    } catch (_) {/* no voice on this phone: the screen still shows everything */}
  }
}
