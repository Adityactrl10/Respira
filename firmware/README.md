# Respira ESP32 Nocturnal Asthma Sentinel — Hardware Guide

Turns an **ESP32 + microphone module on a breadboard** into a privacy-first bedside cough sentinel that streams **only lightweight JSON event timestamps** (zero raw audio!) straight into the **Respira** web app over **USB Web Serial** (`115200 baud`).

## 1. Breadboard Wiring

### Option A — Analog Mic (`MAX9814`, `KY-037`, `KY-038`, `MAX4466`)
| Mic Pin | ESP32 Pin |
|---|---|
| `VCC` / `VDD` | `3V3` |
| `GND` | `GND` |
| `OUT` / `AO` | `GPIO 34` (ADC1) |

> **Important:** On `KY-037` / `KY-038`, connect **`AO` (Analog Out)**, NOT `DO`.

### Option B — Digital I2S Mic (`INMP441`)
| INMP441 Pin | ESP32 Pin |
|---|---|
| `VDD` | `3V3` |
| `GND` | `GND` |
| `L/R` | `GND` |
| `WS` | `GPIO 25` |
| `SCK` | `GPIO 33` |
| `SD` | `GPIO 32` |

## 2. Flash Firmware (Arduino IDE — 4 Steps)
1. Install **ESP32 board support** (`Boards Manager` → `esp32` by Espressif).
2. Open either:
   - `firmware/esp32_sentinel/esp32_sentinel_analog.ino` (for `MAX9814` / `KY-037` / `KY-038`), OR
   - `firmware/esp32_sentinel/esp32_sentinel_inmp441.ino` (for `INMP441`).
3. Select **Board:** `ESP32 Dev Module` and your USB **COM port**, then click **Upload**.
4. **Close the Arduino Serial Monitor** (only one app can hold the COM port).

## 3. Connect Live to Respira
1. Open **Respira** (localhost or Vercel HTTPS) in **desktop Google Chrome or Microsoft Edge**.
2. Go to **Live Cough** → **ESP32 Bedside Sentinel** → click **Connect ESP32 (USB)**.
3. Pick your ESP32 COM port (`CP210x` / `CH340` / `USB Serial`).
4. Cough near the mic — the ESP32 onboard LED flashes, the live SNR bar spikes, and the cough is logged directly into **Summary**, **Flare Risk Score**, **Action Plan**, and **Doctor Brief**!
