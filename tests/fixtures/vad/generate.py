"""Neutral MIT-licensed fixtures, copyright (c) 2026 Open Voice Harness contributors.

speech.wav uses eSpeak NG 1.52.0, built-in en-us formant voice, at 165 words/minute.
Source: https://github.com/espeak-ng/espeak-ng/releases/tag/1.52.0
The generator program is GPL-3.0-or-later; its binary/data are not redistributed.
Generated output from our own text is not covered merely by using a GPL program:
https://www.gnu.org/licenses/gpl-faq.html#GPLOutput
The fixture text, this generator and all four generated WAVs are distributed
under MIT; see apps/web/ASSET-LICENSES.txt. No Apple voice or recording is used.

From this directory, generate the input before running this file:
  espeak-ng -v en-us -s 165 -w /tmp/vad-speech.wav 'Please stop for a moment. The blue cup is on the table.'
  ffmpeg -i /tmp/vad-speech.wav -af 'adelay=500,apad=pad_dur=1.5' -ar 16000 -ac 1 -c:a pcm_s16le speech.wav
Then run this file. No microphone, provider, credentials or paid service is used.
"""
from pathlib import Path
import math
import struct
import wave

root = Path(__file__).parent
with wave.open(str(root / 'speech.wav')) as source:
    speech = struct.unpack('<' + 'h' * source.getnframes(), source.readframes(source.getnframes()))
rate = 16000

def write(name, samples):
    with wave.open(str(root / name), 'wb') as target:
        target.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
        target.writeframes(struct.pack('<' + 'h' * len(samples), *[max(-32768, min(32767, round(s))) for s in samples]))

write('silence.wav', [0] * len(speech))
# A chord arpeggio with a decaying envelope, not speech-shaped noise.
notes = [261.63, 329.63, 392, 523.25]
write('music.wav', [5000 * math.exp(-6 * ((i / rate) % .25)) * math.sin(2 * math.pi * notes[(i // 4000) % 4] * i / rate) if .5 <= i / rate < len(speech) / rate - 1.5 else 0 for i in range(len(speech))])
# Digital loudspeaker-path approximation: attenuation, a one-pole low-pass and reflections.
# This is residual speech echo, not a physical speaker/AEC measurement.
echo = []
filtered = 0
for i in range(len(speech)):
    delayed = sum(gain * speech[i - delay] for delay, gain in [(960, .22), (1440, .1), (2240, .05)] if i >= delay)
    filtered += .35 * (delayed - filtered)
    echo.append(filtered)
write('echo.wav', echo)
