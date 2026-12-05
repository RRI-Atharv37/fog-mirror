# Breath detector evaluation

Compares the handcrafted blow detector with the optional YAMNet detector on the same
labelled clips. It measures the audio detectors only; in the app the mouth-shape gate
rejects more false triggers.

Run `npm run dev`, then open `http://localhost:5173/eval/breath/`.

1. Record: pick a label, a duration, press Record. A WAV (`<label>-<date>-<time>.wav`)
   downloads. Capture uses the app's own audio pipeline and microphone constraints.
2. Move the files into `eval/breath/clips/<label>/` (git-ignored, they are personal
   recordings). Labels: blow, haaa, speech, music, fan, typing, laugh, silence.
   Record at least 3 clips of 10 s per label. Blow at 20-40 cm from the mic.
3. Reload the page, fill in machine, browser and mic, press Evaluate. YAMNet loads
   only then.
4. Download results.json and save it as `eval/breath/results.json`.

The noise floor is the median level over all `silence` clips (-60 dB without any).
Both detectors feed the app's `BreathFusion` in audio-only mode, so the on/off
decision is the production one. YAMNet is run the way the app runs it: a 1.0 s window
every 0.5 s, each score available when its window ends.
