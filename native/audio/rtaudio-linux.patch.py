#!/usr/bin/env python3
# Passt RtAudio 6.0.1 (aus audify 1.10.1) für ML-Remote Linux an:
#  1. Der Gerätename endet auf [hw:Karte,Gerät], damit gleichnamige USB-Soundkarten unterscheidbar sind.
#  2. Wird eine Karte abgezogen, wartet die Schleife 20 ms statt mit voller Rechenlast weiterzulaufen.
#  3. Ist nur die Ausgabe einer Karte offen, bleibt ihr Eingang trotzdem wählbar.
import sys
s = open(sys.argv[1]).read()
def r(a, b, n=1):
    global s
    assert s.count(a) == n, (s.count(a), a); s = s.replace(a, b)
r('sprintf( name, "%s (%s)", snd_ctl_card_info_get_name(ctlinfo), snd_pcm_info_get_id(pcminfo) );',
  'snprintf( name, sizeof(name), "%.70s (%.24s) [hw:%d,%d]", snd_ctl_card_info_get_name(ctlinfo), snd_pcm_info_get_id(pcminfo), card, device );')
r('errorStream_ << "RtApiAlsa::callbackEvent: audio read error, " << snd_strerror( result ) << ".";\n        errorText_ = errorStream_.str();',
  'errorStream_ << "RtApiAlsa::callbackEvent: audio read error, " << snd_strerror( result ) << ".";\n        errorText_ = errorStream_.str(); usleep( 20000 );')
r('errorStream_ << "RtApiAlsa::callbackEvent: audio write error, " << snd_strerror( result ) << ".";\n        errorText_ = errorStream_.str();',
  'errorStream_ << "RtApiAlsa::callbackEvent: audio write error, " << snd_strerror( result ) << ".";\n        errorText_ = errorStream_.str(); usleep( 20000 );')
r('if ( result == -16 ) return false; // device busy ... can\'t probe or use\n    if ( result != -2 ) {', 'if ( result != -2 && result != -16 ) {')
open(sys.argv[2], 'w').write(s)
