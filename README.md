# Respira

**Privacy-first respiratory monitoring, cough bout clustering, live air-quality trigger correlation, and 1-page clinician visit briefs.**

Built as a cross-platform web app so patients and judges can run it directly in any modern browser — no Mac, Xcode, or app-store install required.

---

## Key Features

- **Flare-Up Early Warning Score (0–100):** Combines 3-day cough bout acceleration, nocturnal cough share, PM2.5 air quality, and recent symptom check-ins with automatic red-flag alerts.
- **On-Device Live Acoustic Monitor (MediaPipe YAMNet ML):**
  - Runs Google’s pre-trained **YAMNet** model (521 AudioSet classes) locally in WebAssembly inside the browser — zero raw audio ever leaves the device.
  - Detects **Cough**, **Throat Clear**, **Sneeze / Sniff**, **Wheeze / Gasp**, and **Speech / Ambient**, with a live raw AudioSet prediction readout.
  - Configurable **confidence threshold** and **debounce cooldown** (prevents overlapping-window double counting).
  - **Cough bout clustering** (groups coughs within 8 seconds into clinical bouts).
  - **Real-only local readings** — zero fake or pre-seeded cough events; includes an automatic offline spectral fallback if the ML CDN is unreachable.
- **Contactless Vitals Scan (3-Zone Multi-ROI + POS/CHROM Fusion rPPG):**
  - Modeled after open-source research toolboxes (`phuselab/pyVHR` & `ubicomplab/rPPG-Toolbox`), running 100% locally in the browser with **zero API key and zero video uploaded**.
  - Uses Google’s **478-point Face Landmarker** in WebAssembly to track **Forehead + Left Cheek + Right Cheek** simultaneously (rejects blankets, walls, hands, ears, nose, lips, and side profiles).
  - Applies dual **POS** (Wang et al., 2017) + **CHROM** (de Haan & Jeanne, 2013) cross-spectrum fusion, **zero-phase Butterworth bandpass filtering**, parabolic sub-bin DFT interpolation, and **RMSSD HRV (ms)** peak analysis.
  - Feeds resting **Heart Rate (BPM)**, **Breathing Rate (RPM)**, **HRV (ms)**, and **Signal Quality Index (SQI)** directly into the **Flare-Up Risk Score**, red-flag alerts, and **Doctor Brief**.
- **Weekly Burden Check-In:** Structured quality-of-life survey (bout frequency, sleep disruption, daily task interference, energy, suspected triggers, medication adherence, and doctor notes).
- **Trends & Environmental Correlation:**
  - Exact hour-aligned daily chart, 7-day daytime vs. nighttime split, and 30-day **Cough Bouts vs. PM2.5** overlay.
  - Live air quality & weather lookup powered by [Open-Meteo](https://open-meteo.com/) (free, no API key needed) with Pearson correlation (`r`).
- **1-Page Printable Doctor Brief (SOAP-style):** Clean PDF-ready clinical summary (`window.print()`) plus 30-day CSV export.

---

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4
- **Charts & Icons:** Recharts, Lucide React
- **Audio & Storage:** Web Audio API (`AnalyserNode` FFT), `localStorage`
- **Environmental Data:** Open-Meteo Air Quality & Forecast APIs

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
