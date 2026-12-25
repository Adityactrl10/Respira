# Respira

**Privacy-first respiratory monitoring, cough bout clustering, live air-quality trigger correlation, and 1-page clinician visit briefs.**

Built as a cross-platform web app so patients and judges can run it directly in any modern browser — no Mac, Xcode, or app-store install required.

---

## Key Features

- **Flare-Up Early Warning Score (0–100):** Combines 3-day cough bout acceleration, nocturnal cough share, PM2.5 air quality, and recent symptom check-ins with automatic red-flag alerts.
- **ESP32 Bedside Nocturnal Sentinel (Hardware Edge AI via Web Serial):**
  - Ready-to-flash Arduino firmware in `firmware/esp32_sentinel/` for **analog breadboard mics** (`MAX9814`, `KY-037`, `KY-038` on `GPIO 34`) **and** **digital I2S mics** (`INMP441` on `GPIO 25/33/32`).
  - Runs adaptive noise-floor tracking and cough-burst impulse detection **on-chip** — streams only lightweight JSON timestamps over USB (`115200 baud`, zero raw audio bytes) directly into Respira's live dashboard, Flare Risk Score, Action Plan, and Doctor Brief.
- **On-Device Live Acoustic Monitor (MediaPipe YAMNet ML + Burst Fusion):**
  - Runs Google’s lightweight **YAMNet** model (~4 MB, 521 AudioSet classes) locally in WebAssembly with fast 3-tap anti-aliased 16 kHz resampling, adaptive gain normalization, and acoustic cough-band burst confirmation — smooth & zero lag on phones and laptops.
  - Detects **Cough**, **Throat Clear**, **Sneeze / Sniff**, **Wheeze / Gasp**, and **Speech / Ambient**, with a live raw AudioSet prediction readout.
  - Configurable **confidence threshold** and **debounce cooldown** (prevents overlapping-window double counting).
  - **Cough bout clustering** (groups coughs within 8 seconds into clinical bouts).
  - **Real-only local readings** — zero fake or pre-seeded cough events; includes an automatic offline spectral fallback if the ML CDN is unreachable.
- **SCG + GCG Cardio-Wave Scan (Seismocardiography + Gyrocardiography):**
  - Uses your smartphone’s 3-axis accelerometer **and** gyroscope (`DeviceMotionEvent`) resting flat on the sternum — **no camera, no lighting needed, works in complete darkness**.
  - Extracts **AO (Aortic Valve Opening)** cardiac vibrations + rotational recoil using **MAD artifact despiking**, **SNR-weighted multi-axis SCG/GCG fusion** (`up to 100 Hz`, adaptive `2.5–36 Hz` zero-phase Butterworth bandpass), **Shannon Energy enveloping**, **unbiased ACF + DFT dual consensus with harmonic/sub-harmonic protection**, **median-IBI outlier filtering**, **Systole → Diastole ensemble beat template**, **HRV (`RMSSD` & `SDNN`)**, and **chest-wall tilt breathing rate (RPM)**.
  - Includes a **3-point pre-flight readiness checklist** (`Flat on Chest`, `Body Still`, `Signal Lock`), **organized tabbed Wave Inspector**, **30s / 60s scan modes**, **Screen Wake Lock**, iOS Safari permission handling, 3-second audio/vibration countdown, and **CSV export**.
  - Feeds resting **Heart Rate (BPM)**, **Breathing Rate (RPM)**, **HRV (ms)**, and **SQI** directly into the **Flare-Up Risk Score**, red-flag alerts, and **Doctor Brief**.
- **Quick Finger Pulse (Contact Fingertip PPG):** Optional sitting mode inside the `SCG Scan` tab that uses the rear camera + flashlight (`torch`) for a fast 15s/30s BPM + HRV reading, with strict finger-contact and FFT/ACF consensus gates so tables or blankets never trigger false readings (honestly notifies if a browser such as iPhone Safari blocks torch control).
- **Weekly Burden Check-In:** Structured quality-of-life survey (bout frequency, sleep disruption, daily task interference, energy, suspected triggers, medication adherence, and doctor notes).
- **Trends & Environmental Correlation:**
  - Exact hour-aligned daily chart, 7-day daytime vs. nighttime split, and 30-day **Cough Bouts vs. PM2.5** overlay.
  - Live air quality & weather lookup powered by [Open-Meteo](https://open-meteo.com/) (free, no API key needed) with Pearson correlation (`r`).
- **1-Page Printable Doctor Brief (SOAP-style) + HL7 FHIR R4 Export:** Clean PDF-ready clinical summary (`window.print()`), 30-day CSV export, and one-click interoperable **HL7 FHIR R4 JSON Bundle** (`Patient`, LOINC-coded `Observation`s, `MedicationStatement`s, and `QuestionnaireResponse`).
- **Clinical Asthma Action Plan (`Green / Yellow / Red` Zones) & `ACT` Score:** Maps flare risk, peak expiratory flow (`PEF` L/min vs. personal best), check-in burden, and rescue-inhaler frequency into clear step-by-step zone actions with a 1-tap emergency contact call button.
- **Smartphone Blow-Test (Acoustic Airflow Trend):** Zero-hardware relative effort check inside `Care Log` — blow steadily ~15 cm from the mic for 2–4s to track duration, peak energy, decay smoothness, and anti-wheeze ratio against your own starred healthy baseline (clearly labeled as a relative trend, not a calibrated spirometer).
- **Pre vs. Post-Inhaler Relief Proof & Safe Outdoor Window Optimizer:** Measures real cough-bout reduction in the 30 min after each logged rescue puff, and scans the next 24h Open-Meteo hourly forecast to pinpoint the **best** and **worst** 2-hour outdoor windows for breathing.
- **48-Hour Predictive Pollution Forecast:** Uses Open-Meteo's free 48h hourly forecast to warn proactively before PM2.5 spikes hit.
- **Guided Inhaler Technique Coach & Adherence Streak:** Timed 5-step MDI/spacer guide with built-in **voice-guided audio cues** (`SpeechSynthesis`, EN/HI) alongside rescue overuse alerts (`> 2/week`), controller streak counter, and Peak Flow (`PEF`) logging.
- **Bilingual UI (English ↔ Hindi):** One-tap `EN | हिं` toggle for navigation, Action Plan zones, Summary cards, Inhaler Technique Coach, and SCG chest scan voice instructions.

---

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4
- **Charts & Icons:** Recharts, Lucide React
- **On-Device ML & Sensors:** MediaPipe YAMNet (`@mediapipe/tasks-audio`), `DeviceMotionEvent` SCG + GCG, Web Audio API, `SpeechSynthesis`, `localStorage`
- **Environmental Data:** Open-Meteo Air Quality, Historical & 48h Forecast APIs

---

## Run Locally

```bash
npm install
npm run dev
```

Build for production:

```bash
npm run build
npm run preview
```

---

## Architecture Note & Disclaimer

- The live microphone screener is an **on-device Web Audio heuristic** designed for fast, zero-dependency hackathon demos and easy replacement with a validated ML model (e.g., MediaPipe YAMNet or a fine-tuned cough classifier).
- **Not a medical device:** Respira is an educational/hackathon prototype and does not diagnose or treat any medical condition.

---

## Inspiration & Credits

- Clinical workflow and patient-reported check-in concepts were inspired by Stanford's open-source [CS342/2025-CoughSync](https://github.com/CS342/2025-CoughSync) project.
- All code in this repository was written fresh for **Respira**.
