// Spellings checked against the label list embedded in yamnet.tflite.
const BREATH_CLASSES = new Set([
  "Breathing",
  "Wind noise (microphone)",
  "Wind",
  "Pant",
  "Gasp",
  "Sigh",
  "Whoosh, swoosh, swish",
]);
const SPEECH_CLASS = "Speech";

export interface BreathScores {
  maxBreath: number;
  speech: number;
}

export function pickBreathScores(
  categories: { categoryName: string; score: number }[],
): BreathScores {
  let maxBreath = 0;
  let speech = 0;
  for (const { categoryName, score } of categories) {
    if (BREATH_CLASSES.has(categoryName)) maxBreath = Math.max(maxBreath, score);
    else if (categoryName === SPEECH_CLASS) speech = score;
  }
  return { maxBreath, speech };
}
