// Added for RieMail by Rie Sources.
import type { RuleSound } from "../db/filters";

/** Tones as [frequency in Hz, start, length in seconds]. */
export const BUILT_IN_SOUNDS: Record<string, [number, number, number][]> = {
  Chime: [[880, 0, 0.18], [1320, 0.15, 0.35]],
  Ding: [[1568, 0, 0.5]],
  Alert: [[988, 0, 0.12], [988, 0.18, 0.12], [988, 0.36, 0.22]],
};

/** A sound file is stored inside the rule, so it is kept small. */
export const MAX_SOUND_BYTES = 1_000_000;

export async function soundFromFile(file: File): Promise<RuleSound> {
  if (file.size > MAX_SOUND_BYTES) throw new Error("Choose a sound file smaller than 1 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return { name: file.name, data: btoa(binary) };
}

/** Never throws: a rule's sound must not stop the mail check. */
export async function playRuleSound(sound: RuleSound): Promise<void> {
  try {
    const context = new AudioContext();
    let length = 0;
    if (sound.data) {
      const bytes = Uint8Array.from(atob(sound.data), (c) => c.charCodeAt(0));
      const source = context.createBufferSource();
      source.buffer = await context.decodeAudioData(bytes.buffer);
      source.connect(context.destination);
      source.start();
      length = source.buffer.duration;
    } else {
      for (const [frequency, start, duration] of BUILT_IN_SOUNDS[sound.name] ?? BUILT_IN_SOUNDS["Chime"]!) {
        const at = context.currentTime + start;
        const tone = context.createOscillator();
        const volume = context.createGain();
        tone.frequency.value = frequency;
        volume.gain.setValueAtTime(0.2, at);
        volume.gain.exponentialRampToValueAtTime(0.001, at + duration);
        tone.connect(volume).connect(context.destination);
        tone.start(at);
        tone.stop(at + duration);
        length = Math.max(length, start + duration);
      }
    }
    setTimeout(() => void context.close(), (length + 0.5) * 1000);
  } catch (err) {
    console.warn("Could not play the rule's sound:", err);
  }
}
