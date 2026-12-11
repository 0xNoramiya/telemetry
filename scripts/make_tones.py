#!/usr/bin/env python3
"""Generate Telemetry's alarm tones as WAV files.

The pulse patterns are modelled on the auditory alarm signals in
IEC 60601-1-8 (the alarm standard for medical monitors), approximated from
public summaries. This is not a compliance claim.

  HIGH       10 pulses grouped 3-2, 3-2, fast. Loops until acknowledged.
  MEDIUM     3 pulses, slower. Repeats until acknowledged.
  LOW        2 pulses, soft. Plays once.
  TECHNICAL  1 long low pulse. Plays once.

Each pulse is a fundamental between 150 and 1000 Hz plus four harmonics, so
the tone stays audible and locatable through a phone speaker.

Run: python3 scripts/make_tones.py
"""
import math
import struct
import wave
from pathlib import Path

RATE = 22050
OUT = Path(__file__).resolve().parent.parent / "mobile" / "assets" / "sounds"

# Relative level of harmonics 1 to 5.
HARMONICS = [1.0, 0.55, 0.4, 0.28, 0.18]


def pulse(freq: float, ms: int, edge: float, level: float) -> list[float]:
    """One pulse with raised-cosine rise and fall. `edge` is the share of the pulse spent on each."""
    n = int(RATE * ms / 1000)
    ramp = max(1, int(n * edge))
    norm = sum(HARMONICS)
    out = []
    for i in range(n):
        t = i / RATE
        s = sum(a * math.sin(2 * math.pi * freq * (k + 1) * t) for k, a in enumerate(HARMONICS)) / norm
        if i < ramp:
            s *= 0.5 - 0.5 * math.cos(math.pi * i / ramp)
        elif i >= n - ramp:
            s *= 0.5 - 0.5 * math.cos(math.pi * (n - i) / ramp)
        out.append(s * level)
    return out


def silence(ms: int) -> list[float]:
    return [0.0] * int(RATE * ms / 1000)


def write(name: str, samples: list[float]) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"{name}.wav"
    with wave.open(str(path), "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(RATE)
        f.writeframes(b"".join(struct.pack("<h", int(max(-1.0, min(1.0, s)) * 32767)) for s in samples))
    print(f"{path.relative_to(OUT.parent.parent.parent)}  {len(samples) / RATE:.1f} s")


def high() -> list[float]:
    # Rising then falling within each group, the contour monitors use to say "urgent".
    notes = [523, 659, 784, 880, 988]
    p = lambda f: pulse(f, 150, 0.15, 0.95)
    gap, mid, long = silence(90), silence(330), silence(650)
    group = p(notes[0]) + gap + p(notes[1]) + gap + p(notes[2]) + mid + p(notes[3]) + gap + p(notes[4])
    # The trailing silence sets how often the burst repeats when the file loops.
    return group + long + group + silence(2600)


def medium() -> list[float]:
    p = lambda f: pulse(f, 220, 0.25, 0.8)
    gap = silence(220)
    return p(523) + gap + p(659) + gap + p(784) + silence(9000)


def low() -> list[float]:
    return pulse(440, 240, 0.3, 0.5) + silence(260) + pulse(349, 240, 0.3, 0.5) + silence(200)


def technical() -> list[float]:
    return pulse(294, 420, 0.3, 0.5) + silence(200)


if __name__ == "__main__":
    write("alarm_high", high())
    write("alarm_medium", medium())
    write("alarm_low", low())
    write("alarm_technical", technical())
